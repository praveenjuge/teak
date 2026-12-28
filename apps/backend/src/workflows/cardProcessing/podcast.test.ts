import { test } from "bun:test";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { freezeObject, gatedEnv } from "../../deletionGate/deletionGate";
import type { FilesOp } from "../../ops/ops";
import {
  createCardVault,
  createFakeOps,
  type FakeCard,
  makeCard,
  type OpAnswer,
  runStep,
  testDeps,
  testEnv,
  testJob,
} from "../../test/cardProcessingKit";
import { failureText } from "../../test/effects";
import { FakeBucket, withObjectGates } from "../../test/testsupport";
import { type FilesOpRunner, filesOp } from "../filesOps";
import { createWorkflowTelemetry } from "../telemetry";
import { transcribePodcastEpisode } from "./podcast";

const EPISODE_PAGE = "https://podcast.example.com/episodes/42";
const AUDIO = "https://audio.example.com/42.mp3";
const TRACK = "trackPodcastAudio";
const UPDATE_AI = "updateCardAI";

let aiPrompts: string[];
let aiFails: boolean;

const workersAi = {
  run: (_model: string, input: { messages: { content: string }[] }) => {
    aiPrompts.push(input.messages.at(-1)?.content ?? "");
    return Promise.resolve({
      response: aiFails
        ? "not json at all"
        : JSON.stringify({
            language: "en",
            summary: "An episode about leaves",
            tags: ["leaves", "botany"],
          }),
      usage: { completion_tokens: 30, prompt_tokens: 120 },
    });
  },
};

const transcribed = (text: string): OpAnswer => ({
  data: {
    facts: {
      container: "mp3",
      durationSeconds: 1800,
      hasAudio: true,
      hasVideo: false,
      height: null,
      videoCodec: null,
      width: null,
    },
    transcript: { status: "completed", text },
  },
});

const ogAudio = (url: string) => ({
  results: [{ attributes: [{ name: "content", value: url }] }],
  selector: "meta[property='og:audio']",
});

const podcastCard = (fields: Partial<FakeCard> = {}): Partial<FakeCard> => ({
  metadata: {
    linkCategory: {
      category: "podcast",
      fetchedAt: 1,
      sourceUrl: EPISODE_PAGE,
    },
    linkPreview: {
      raw: [ogAudio(AUDIO)],
      status: "success",
      title: "Episode 42: Leaves",
    },
  },
  type: "link",
  url: EPISODE_PAGE,
  ...fields,
});

const audioResponse = () =>
  new Response(new Uint8Array([1, 2, 3, 4]), {
    headers: { "content-length": "4", "content-type": "audio/mpeg" },
  });

const setup = (
  fields: Partial<FakeCard>,
  {
    aiPaused = false,
    handlers = {},
    network = (url: string) => (url === AUDIO ? audioResponse() : undefined),
    processAudio = transcribed("Today we talk about leaves."),
  }: {
    aiPaused?: boolean;
    handlers?: Parameters<typeof createCardVault>[1];
    network?: (url: string) => Response | undefined;
    processAudio?: OpAnswer | ((params: Record<string, unknown>) => OpAnswer);
  } = {}
) => {
  const card = makeCard(fields);
  const backend = createCardVault(card, handlers);
  const fakes = createFakeOps({ "process-audio": processAudio });
  const bucket = new FakeBucket();
  const env = gatedEnv(
    withObjectGates(
      testEnv({
        AI: workersAi as never,
        BUCKET: bucket as never,
        ...(aiPaused ? { AI_PAUSED: "true" } : {}),
      })
    )
  );
  const ops: FilesOpRunner = (spec) =>
    spec.op === ("generate-link-metadata" satisfies FilesOp) ||
    spec.op === ("delete-object" satisfies FilesOp)
      ? filesOp(env, spec)
      : fakes.ops(spec);
  const siteRequests: string[] = [];
  const site = (url: string) => {
    siteRequests.push(url);
    return Promise.resolve(
      network(url) ?? new Response("missing", { status: 404 })
    );
  };
  const job = testJob(
    env,
    testDeps(env, backend.binding, ops, {
      podcastFetch: { episode: site, feed: site },
    })
  );
  const run = () =>
    runStep(transcribePodcastEpisode(job, createWorkflowTelemetry(env)));
  const tracked = () =>
    backend.callsTo(TRACK).map((call) => ({
      key: String(call.args.key),
      stored: call.args.stored,
    }));
  return {
    bucket,
    card,
    backend,
    env,
    fakes,
    job,
    run,
    siteRequests,
    tracked,
  };
};

const expectCleanedUp = (
  ctx: Pick<ReturnType<typeof setup>, "bucket" | "card" | "tracked">
) => {
  const calls = ctx.tracked();
  expect(calls.map((call) => call.stored)).toEqual([true, false]);
  expect(calls[0]?.key).toBe(calls[1]?.key);
  expect(calls[0]?.key).toContain("/podcast-audio/");
  expect(ctx.bucket.objects.size).toBe(0);
  expect(ctx.bucket.multipartUploads.size).toBe(0);
  expect(ctx.card.workflowArtifactKeys).toEqual([]);
};

beforeEach(() => {
  aiPrompts = [];
  aiFails = false;
});

describe("transcribePodcastEpisode", () => {
  it.live(
    "stores the transcript and a summary and tags from what is said",
    () =>
      Effect.gen(function* () {
        const ctx = setup(podcastCard());

        expect(yield* Effect.promise(() => ctx.run())).toEqual({
          transcribed: true,
        });

        const saved = ctx.backend.callsTo(UPDATE_AI).at(-1);
        expect(saved?.args).toMatchObject({
          aiLanguage: "en",
          aiSummary: "An episode about leaves",
          aiTags: ["leaves", "botany"],
          aiTranscript: "Today we talk about leaves.",
        });
        expect(saved?.args.processingStatus).toBeUndefined();
        expect(saved?.guard).toMatchObject({ rev: 1 });
        expect(aiPrompts[0]).toContain("Title: Episode 42: Leaves");
        expect(aiPrompts[0]).toContain(
          "Transcript: Today we talk about leaves."
        );
        expect(ctx.siteRequests).toEqual([AUDIO]);
        expectCleanedUp(ctx);
      })
  );

  it.live("audio the worker declines gets no transcript and is deleted", () =>
    Effect.gen(function* () {
      const ctx = setup(podcastCard(), {
        processAudio: { declined: "UNSUPPORTED_TYPE", message: "undecodable" },
      });

      expect(yield* Effect.promise(() => ctx.run())).toEqual({
        reason: "worker_declined",
        transcribed: false,
      });
      expect(ctx.backend.callsTo(UPDATE_AI)).toEqual([]);
      expectCleanedUp(ctx);
    })
  );

  it.live(
    "a summary that fails keeps the transcript and the page's summary",
    () =>
      Effect.gen(function* () {
        aiFails = true;
        const ctx = setup(
          podcastCard({ aiSummary: "From the page", aiTags: ["page"] })
        );

        expect(yield* Effect.promise(() => ctx.run())).toEqual({
          transcribed: true,
        });
        const saved = ctx.backend.callsTo(UPDATE_AI).at(-1)?.args;
        expect(saved?.aiTranscript).toBe("Today we talk about leaves.");
        expect(saved?.aiSummary).toBeUndefined();
        expect(saved?.aiTags).toBeUndefined();
        expect(saved).not.toHaveProperty("aiLanguage");
        expect(ctx.card).toMatchObject({
          aiSummary: "From the page",
          aiTags: ["page"],
          aiTranscript: "Today we talk about leaves.",
        });
        expectCleanedUp(ctx);
      })
  );

  it.live("audio that can't be deleted stays listed on the card", () =>
    Effect.gen(function* () {
      const ctx = setup(podcastCard());
      ctx.bucket.delete = () => {
        throw new Error("r2 unavailable");
      };

      expect(yield* Effect.promise(() => ctx.run())).toEqual({
        transcribed: true,
      });
      const calls = ctx.tracked();
      expect(calls.map((call) => call.stored)).toEqual([true]);
      expect(ctx.card.workflowArtifactKeys).toEqual([calls[0]?.key]);
    })
  );

  it.live(
    "a busy renderer throws for the step's retry, after deleting the audio",
    () =>
      Effect.gen(function* () {
        const ctx = setup(podcastCard(), {
          processAudio: { throws: new Error("files_worker_error:BUSY:503:x") },
        });

        expect(yield* failureText(Effect.promise(() => ctx.run()))).toContain(
          "BUSY"
        );
        expectCleanedUp(ctx);
      })
  );

  it.live("past the owner's hourly limit nothing is downloaded", () =>
    Effect.gen(function* () {
      const ctx = setup(podcastCard(), {
        handlers: {
          takePodcastTranscriptSlot: () => false,
        },
      });

      expect(yield* Effect.promise(() => ctx.run())).toEqual({
        reason: "rate_limited",
        transcribed: false,
      });
      expect(ctx.siteRequests).toEqual([]);
      expect(ctx.tracked()).toEqual([]);
    })
  );

  test.each([
    ["a card in Trash", podcastCard({ isDeleted: true }), {}, "not_podcast"],
    ["AI paused", podcastCard(), { aiPaused: true }, "ai_off"],
  ])("%s asks nothing", (_name, fields, options, reason) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const ctx = setup(fields, options);

        expect(yield* Effect.promise(() => ctx.run())).toEqual({
          reason,
          transcribed: false,
        });
        expect(ctx.siteRequests).toEqual([]);
        expect(ctx.tracked()).toEqual([]);
      })
    )
  );

  it.live(
    "an account being deleted fences the episode's key, so no audio is stored",
    () =>
      Effect.gen(function* () {
        let env: ReturnType<typeof setup>["env"] | undefined;
        const ctx = setup(podcastCard(), {
          handlers: {
            registerObject: (args) =>
              Promise.resolve(env && freezeObject(env, String(args.key))).then(
                () => true
              ),
          },
        });
        env = ctx.env;

        expect(yield* Effect.promise(() => ctx.run())).toEqual({
          reason: "blocked",
          transcribed: false,
        });
        expect(ctx.bucket.multipartUploads.size).toBe(0);
        expect(ctx.bucket.multipartCompletions).toEqual([]);
        expect(ctx.fakes.calls).toEqual([]);
        expect(ctx.backend.callsTo(UPDATE_AI)).toEqual([]);
      })
  );

  it.live(
    "an edit during transcription refuses the write and still deletes the audio",
    () =>
      Effect.gen(function* () {
        const ctx = setup(podcastCard(), {
          processAudio: () => {
            ctx.card.processingRev = 2;
            return transcribed("Today we talk about leaves.");
          },
        });

        expect(yield* failureText(Effect.promise(() => ctx.run()))).toContain(
          "stale_processing_revision"
        );
        expect(ctx.card.aiTranscript).toBeUndefined();
        expect(ctx.bucket.objects.size).toBe(0);
        expectCleanedUp(ctx);
      })
  );
});
