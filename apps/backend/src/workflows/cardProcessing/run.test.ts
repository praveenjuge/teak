import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Deferred, Effect, Fiber } from "effect";
import { SCRAPE_ELEMENTS } from "../../linkPreview/selectors";
import type { FilesOp } from "../../ops/ops";
import { buildSelectorResultsFromHtml, FilesOpError } from "../../protocol";
import {
  CARD_ID,
  createCardVault,
  createFakeOps,
  type FakeCard,
  makeCard,
  type OpAnswer,
  runStep,
  testDeps,
  testEnv,
  textMetadataAnswer,
} from "../../test/cardProcessingKit";
import { failureText, until } from "../../test/effects";
import { createFakeStep } from "../../test/fakeStep";
import { TEST_VAULT } from "../../test/fakeVault";
import { opError } from "../../test/opsHarness";
import { FakeBucket } from "../../test/testsupport";
import type { CardProcessingDeps } from "./context";
import { AI_CAPACITY_RETRIES, runCardProcessing } from "./run";

const gzipBase64 = Effect.fnUntraced(function* (text: string) {
  const bytes = new Uint8Array(
    yield* Effect.promise(() =>
      new Response(
        new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))
      ).arrayBuffer()
    )
  );
  return btoa(String.fromCharCode(...bytes));
});

const PAGE_HTML = `<html><head>
  <title>Fallback</title>
  <meta property="og:title" content="A good article">
  <meta property="og:description" content="About good things">
</head><body></body></html>`;

const linkPage = Effect.fnUntraced(function* () {
  return {
    data: {
      charset: "utf-8",
      fetched: true,
      htmlGzipBase64: yield* gzipBase64(PAGE_HTML),
      pageUrl: "https://example.com/article",
      selectors: buildSelectorResultsFromHtml(PAGE_HTML, SCRAPE_ELEMENTS),
      source: "static",
    },
  };
});

const clefAnswer = (decision: null) => ({
  data: { decision, model: "@cf/cloudflare/clef", version: 1 },
});

const archivedPage = (params: Record<string, unknown>): OpAnswer => ({
  data: {
    bytes: 2048,
    kind: "full",
    pageUrl: params.url,
    source: params.snapshotKey ? "extension" : "server",
    storageKey: params.destinationKey,
    stored: true,
  },
});

const NOT_AN_ARTICLE: OpAnswer = {
  data: { kind: "none", reason: "too_short", wordCount: 40 },
};

const NO_DECISIONS: Partial<
  Record<FilesOp, OpAnswer | ((params: Record<string, unknown>) => OpAnswer)>
> = {
  "archive-page": archivedPage,
  "extract-article": NOT_AN_ARTICLE,
  "decide-card-type": clefAnswer(null),
  "decide-link-category": clefAnswer(null),
};

const setup = (
  card: FakeCard | null,
  answers: Partial<Record<FilesOp, OpAnswer | (() => OpAnswer)>>,
  options: {
    bucket?: FakeBucket;
    deps?: Partial<CardProcessingDeps>;
    archiveOnly?: boolean;
    aiPaused?: boolean;
    articleOnly?: boolean;
    handlers?: Parameters<typeof createCardVault>[1];
    metadataOnly?: boolean;
    posthog?: boolean;
    refresh?: boolean;
    rev?: number;
    step?: Parameters<typeof createFakeStep>[0];
  } = {}
) => {
  const backend = createCardVault(card, options.handlers);
  const ops = createFakeOps({ ...NO_DECISIONS, ...answers });
  const fakeStep = createFakeStep(options.step);
  const env = testEnv({
    ...(options.bucket
      ? { BUCKET: options.bucket as unknown as R2Bucket }
      : {}),
    ...(options.aiPaused ? { AI_PAUSED: "true" } : {}),
    ...(options.posthog ? { POSTHOG_PROJECT_TOKEN: "phc_test" } : {}),
  });
  const run = () =>
    runStep(
      runCardProcessing(
        {
          env,
          instanceId: `card-${CARD_ID}-${options.rev ?? 1}`,
          params: {
            cardId: CARD_ID,
            vault: TEST_VAULT,
            ...(options.archiveOnly ? { archiveOnly: true } : {}),
            ...(options.articleOnly ? { articleOnly: true } : {}),
            ...(options.metadataOnly ? { metadataOnly: true } : {}),
            ...(options.refresh ? { refresh: true } : {}),
            rev: options.rev ?? 1,
          },
          step: fakeStep.step,
        },
        testDeps(env, backend.binding, ops.ops, options.deps)
      )
    );
  return { backend, card, fakeStep, ops, run };
};

const stageHistory = (
  writes: { stage: string; status: string }[],
  stage: string
) => writes.filter((write) => write.stage === stage).map((w) => w.status);

const reported = (backend: ReturnType<typeof createCardVault>) =>
  backend.callsTo("completeDispatch").map((call) => call.args.status);

const linkCard = (url = "https://example.com/article") =>
  makeCard({
    content: url,
    processingStatus: {
      categorize: { status: "pending" },
      classify: { status: "pending" },
      metadata: { status: "pending" },
      renderables: { status: "completed" },
    },
    metadataStatus: "pending",
    type: "link",
    url,
  });

describe("card processing", () => {
  it.live(
    "a text card: classify, then metadata, each marked in progress first",
    () =>
      Effect.gen(function* () {
        const card = makeCard({ content: "Notes about typography" });
        const { backend, fakeStep, ops, run } = setup(card, {
          "generate-text-metadata": textMetadataAnswer(["type", "fonts"]),
        });

        const result = yield* Effect.promise(() => run());

        expect(fakeStep.names()).toEqual([
          "load card",
          "classify",
          "generate metadata",
          "emit completion",
          "report complete",
        ]);
        expect(stageHistory(backend.stageWrites, "classify")).toEqual([
          "in_progress",
          "completed",
        ]);
        expect(stageHistory(backend.stageWrites, "metadata")).toEqual([
          "in_progress",
          "completed",
        ]);
        expect(card.aiTags).toEqual(["type", "fonts"]);
        expect(ops.opsCalled()).toEqual([
          "decide-card-type",
          "generate-text-metadata",
        ]);
        expect(result).toMatchObject({
          classification: { type: "text" },
          metadata: { aiTagsCount: 2, mode: "completed" },
          mode: "completed",
        });
        expect(reported(backend)).toEqual(["complete"]);
      })
  );

  it.live(
    "a run that PostHog is slow to answer finishes the card, then waits for its events",
    () =>
      Effect.gen(function* () {
        const originalFetch = globalThis.fetch;
        const answered = yield* Deferred.make<Response>();
        const sent: string[] = [];
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            globalThis.fetch = originalFetch;
          })
        );
        globalThis.fetch = ((_url: string, init: RequestInit) => {
          const { batch } = JSON.parse(String(init.body)) as {
            batch: { event: string }[];
          };
          sent.push(...batch.map(({ event }) => event));
          return Effect.runPromise(
            Effect.map(Deferred.await(answered), (answer) => answer.clone())
          );
        }) as unknown as typeof fetch;
        const card = makeCard({ content: "Notes about typography" });
        const { backend, run } = setup(
          card,
          { "generate-text-metadata": textMetadataAnswer(["type"]) },
          { posthog: true }
        );

        const running = yield* Effect.forkChild(Effect.promise(() => run()));
        yield* until(() => reported(backend).length > 0 && sent.length === 3);
        expect(card.aiTags).toEqual(["type"]);
        expect(reported(backend)).toEqual(["complete"]);
        expect(sent).toEqual([
          "$ai_generation",
          "$ai_generation",
          "card_processing_completed",
        ]);
        expect(running.pollUnsafe()).toBeUndefined();

        yield* Deferred.succeed(answered, new Response("{}"));
        expect(yield* Fiber.join(running)).toMatchObject({ mode: "completed" });
      })
  );

  it.live("every card-processing write carries the run's revision", () =>
    Effect.gen(function* () {
      const { backend, run } = setup(makeCard({ content: "Some text" }), {
        "generate-text-metadata": textMetadataAnswer(),
      });
      yield* Effect.promise(() => run());
      const writes = backend.calls.filter(
        (call) => call.kind === "mutation" && call.name !== "completeDispatch"
      );
      expect(writes.length).toBeGreaterThan(0);
      for (const write of writes) {
        expect(write.guard).toEqual({ cardId: CARD_ID, rev: 1 });
      }
    })
  );

  it.live(
    "a link card: metadata, categorization, AI metadata, then its screenshot",
    () =>
      Effect.gen(function* () {
        const card = linkCard();
        const page = yield* linkPage();
        const { backend, fakeStep, ops, run } = setup(card, {
          "capture-screenshot": { data: { height: 900, width: 1440 } },
          "extract-image-text": { data: { text: "A good article\nRead more" } },
          "fetch-link-page": page,
          "generate-link-metadata": textMetadataAnswer(["article"]),
        });

        yield* Effect.promise(() => run());

        expect(fakeStep.names()).toEqual([
          "load card",
          "classify",
          "fetch link metadata",
          "categorize",
          "generate metadata",
          "emit completion",
          "archive page",
          "capture screenshot",
          "read link image text",
          "extract article",
          "report complete",
        ]);
        const screenshotKey = (
          card.metadata as { linkPreview: { screenshotStorageKey: string } }
        ).linkPreview.screenshotStorageKey;
        expect(
          ops.calls
            .filter((call) => call.op === "extract-image-text")
            .map((call) => call.params.sourceKey)
        ).toEqual([screenshotKey]);
        expect(card.aiOcrText).toBe("A good article\nRead more");
        expect(card.ocrCheckedAt).toEqual(expect.any(Number));
        expect(
          (card.metadata as { linkPreview: { title: string } }).linkPreview
            .title
        ).toBe("A good article");
        expect(stageHistory(backend.stageWrites, "categorize")).toEqual([
          "in_progress",
          "completed",
        ]);
        expect(stageHistory(backend.stageWrites, "screenshot")).toEqual([
          "in_progress",
          "completed",
        ]);
        expect(
          ops.opsCalled().filter((op) => op === "fetch-link-page")
        ).toEqual(["fetch-link-page", "fetch-link-page"]);
        const capture = ops.calls.find(
          (call) => call.op === "capture-screenshot"
        );
        expect(capture?.params).toEqual({
          archiveKey: (card.pageArchive as { storageKey: string }).storageKey,
          destinationKey: expect.stringContaining("/screenshot/"),
        });
        expect(backend.callsTo("updateCardScreenshot")).toHaveLength(1);
      })
  );

  const EPISODE_HTML = `<html><head>
  <title>Episode 42</title>
  <meta property="og:title" content="Episode 42: Leaves">
  <meta property="og:audio" content="https://audio.example.com/42.mp3">
</head><body></body></html>`;

  const episodeAudio = (url: string) =>
    Promise.resolve(
      url === "https://audio.example.com/42.mp3"
        ? new Response(new Uint8Array([1, 2, 3]), {
            headers: { "content-type": "audio/mpeg" },
          })
        : new Response("missing", { status: 404 })
    );

  const podcastRun = Effect.fnUntraced(function* (
    step?: Parameters<typeof createFakeStep>[0],
    processAudio: OpAnswer | (() => OpAnswer) = {
      data: {
        facts: { durationSeconds: 1800, hasAudio: true, hasVideo: false },
        transcript: { status: "completed", text: "Today, leaves." },
      },
    }
  ) {
    const card = linkCard("https://example.com/podcast/episode-42");
    const ctx = setup(
      card,
      {
        "capture-screenshot": { data: { height: 900, width: 1440 } },
        "delete-object": { data: { deleted: true } },
        "extract-image-text": { data: { text: "" } },
        "fetch-link-page": {
          data: {
            charset: "utf-8",
            fetched: true,
            htmlGzipBase64: yield* gzipBase64(EPISODE_HTML),
            pageUrl: "https://example.com/podcast/episode-42",
            selectors: buildSelectorResultsFromHtml(
              EPISODE_HTML,
              SCRAPE_ELEMENTS
            ),
            source: "static",
          },
        },
        "generate-link-metadata": textMetadataAnswer(["podcast"]),
        "process-audio": processAudio,
      },
      {
        bucket: new FakeBucket(),
        deps: { podcastFetch: { episode: episodeAudio, feed: episodeAudio } },
        step,
      }
    );
    return { card, ...ctx };
  });

  it.live("a podcast link's transcript comes after the run has completed", () =>
    Effect.gen(function* () {
      const { card, backend, fakeStep, run } = yield* podcastRun();

      const result = yield* Effect.promise(() => run());

      expect(
        (card.metadata as { linkCategory: { category: string } }).linkCategory
          .category
      ).toBe("podcast");
      expect(fakeStep.names()).toEqual([
        "load card",
        "classify",
        "fetch link metadata",
        "categorize",
        "generate metadata",
        "emit completion",
        "find podcast episode",
        "transcribe podcast",
        "archive page",
        "capture screenshot",
        "read link image text",
        "extract article",
        "report complete",
      ]);
      expect(
        Object.values(card.processingStatus ?? {}).map((stage) => stage.status)
      ).not.toContain("in_progress");
      expect(
        fakeStep.records.find((record) => record.name === "transcribe podcast")
      ).toMatchObject({ outcome: "ok" });
      expect(card.aiTranscript).toBe("Today, leaves.");
      expect(card.workflowArtifactKeys).toEqual([]);
      expect(result).toMatchObject({ mode: "completed" });
      expect(reported(backend)).toEqual(["complete"]);
    })
  );

  const finalError = (message: string) =>
    Object.assign(new Error(message), { name: "NonRetryableError" });

  it.live(
    "a screenshot that fails for good is recorded failed and the run completes",
    () =>
      Effect.gen(function* () {
        const card = linkCard();
        const { backend, run } = setup(card, {
          "capture-screenshot": { throws: finalError("renderer_refused") },
          "fetch-link-page": yield* linkPage(),
          "generate-link-metadata": textMetadataAnswer(["article"]),
        });

        const result = yield* Effect.promise(() => run());

        expect(result).toMatchObject({ mode: "completed" });
        expect(card.processingStatus?.screenshot).toMatchObject({
          error: "screenshot_error",
          status: "failed",
        });
        expect(reported(backend)).toEqual(["complete"]);
      })
  );

  const refreshedLink = () =>
    makeCard({
      ...linkCard(),
      metadata: {
        linkPreview: {
          status: "success",
          title: "Stored title",
          url: "https://example.com/article",
        },
      },
    });

  it.live(
    "a refresh that can't read the page keeps the stored preview and finishes",
    () =>
      Effect.gen(function* () {
        const card = refreshedLink();
        const { backend, fakeStep, ops, run } = setup(
          card,
          {
            "capture-screenshot": { data: { height: 900, width: 1440 } },
            "fetch-link-page": { declined: "RENDERER_UNAVAILABLE" },
            "generate-link-metadata": textMetadataAnswer(["article"]),
          },
          { refresh: true }
        );

        expect(yield* Effect.promise(() => run())).toMatchObject({
          mode: "completed",
        });
        expect(
          ops.opsCalled().filter((op) => op === "fetch-link-page").length
        ).toBeGreaterThan(2);
        expect(fakeStep.names()).toContain("keep link preview after refresh");
        expect(card.metadataStatus).toBe("completed");
        expect(
          (card.metadata as { linkPreview: { title: string } }).linkPreview
            .title
        ).toBe("Stored title");
        expect(card.processingStatus?.categorize?.status).toBe("completed");
        expect(reported(backend)).toEqual(["complete"]);
      })
  );

  it.live(
    "a metadata-only run regenerates the AI metadata and nothing else",
    () =>
      Effect.gen(function* () {
        const card = makeCard({
          content: "https://example.com/article",
          metadata: { linkPreview: { status: "success", title: "Kept" } },
          processingStatus: {
            categorize: { status: "completed" },
            classify: { confidence: 0.9, status: "completed" },
            metadata: { status: "pending" },
            renderables: { status: "completed" },
            screenshot: { status: "completed" },
          },
          type: "link",
          url: "https://example.com/article",
        });
        const { backend, fakeStep, ops, run } = setup(
          card,
          { "generate-link-metadata": textMetadataAnswer(["article"]) },
          { metadataOnly: true }
        );

        yield* Effect.promise(() => run());

        expect(fakeStep.names()).toEqual([
          "load card",
          "generate metadata",
          "report complete",
        ]);
        expect(ops.opsCalled()).toEqual(["generate-link-metadata"]);
        expect(card.aiTags).toEqual(["article"]);
        expect(
          backend.stageWrites.filter((write) => write.stage !== "metadata")
        ).toEqual([]);
      })
  );

  it.live("a metadata-only run takes a screenshot the link never got", () =>
    Effect.gen(function* () {
      const card = makeCard({
        content: "https://example.com/article",
        metadata: { linkPreview: { status: "success", title: "Kept" } },
        processingStatus: {
          categorize: { status: "completed" },
          classify: { confidence: 0.9, status: "completed" },
          metadata: { status: "pending" },
          renderables: { status: "completed" },
        },
        type: "link",
        url: "https://example.com/article",
      });
      const { ops, run } = setup(
        card,
        {
          "capture-screenshot": { data: { height: 900, width: 1440 } },
          "fetch-link-page": yield* linkPage(),
          "generate-link-metadata": textMetadataAnswer(["article"]),
        },
        { metadataOnly: true }
      );

      yield* Effect.promise(() => run());

      expect(ops.opsCalled()).toContain("capture-screenshot");
    })
  );

  const imageRun = (size?: { height: number; width: number }) =>
    setup(
      makeCard({
        fileKey: "users/x/cards/c/file/a.png",
        fileMetadata: { fileName: "a.png", mimeType: "image/png", ...size },
        processingStatus: {
          categorize: { status: "completed" },
          classify: { confidence: 0.97, status: "completed" },
          metadata: { status: "pending" },
          renderables: { status: "pending" },
        },
        type: "image",
      }),
      {
        "analyze-image": {
          data: { height: 600, palette: ["#112233"], width: 800 },
        },
        "generate-image-metadata": {
          data: { summary: "A photo", tags: ["sky"] },
        },
      }
    );

  it.live("an image card: described while its colors are read", () =>
    Effect.gen(function* () {
      const { backend, card, fakeStep, run } = imageRun({
        height: 600,
        width: 800,
      });

      yield* Effect.promise(() => run());

      expect(fakeStep.names().toSorted()).toEqual([
        "emit completion",
        "extract palette",
        "generate metadata",
        "generate renderables",
        "load card",
        "report complete",
      ]);
      // Both stages started before either finished.
      const started = backend.stageWrites
        .filter(({ stage }) => stage === "metadata" || stage === "renderables")
        .map(({ status }) => status);
      expect(started).toEqual([
        "in_progress",
        "in_progress",
        "completed",
        "completed",
      ]);
      expect(card?.aiSummary).toBe("A photo");
      expect(reported(backend)).toEqual(["complete"]);
    })
  );

  it.live("an image of unknown size: its size first, then metadata", () =>
    Effect.gen(function* () {
      const { backend, card, fakeStep, run } = imageRun();

      yield* Effect.promise(() => run());

      expect(fakeStep.names()).toEqual([
        "load card",
        "generate renderables",
        "extract palette",
        "generate metadata",
        "emit completion",
        "report complete",
      ]);
      expect(stageHistory(backend.stageWrites, "renderables")).toEqual([
        "in_progress",
        "completed",
      ]);
      expect(card?.aiSummary).toBe("A photo");
    })
  );

  it.live("a video card: its thumbnail before metadata, which reads it", () =>
    Effect.gen(function* () {
      const card = makeCard({
        fileKey: "users/x/cards/c/file/a.mp4",
        fileMetadata: { fileName: "a.mp4", mimeType: "video/mp4" },
        processingStatus: {
          classify: { status: "completed" },
          metadata: { status: "pending" },
          renderables: { status: "pending" },
        },
        type: "video",
      });
      const { fakeStep, ops, run } = setup(card, {
        "extract-video-frame": {
          data: {
            durationSeconds: 12,
            facts: null,
            originalHeight: 720,
            originalWidth: 1280,
            palette: [],
            scrub: null,
          },
        },
        "generate-image-metadata": {
          data: { summary: "A clip", tags: ["clip"] },
        },
        "process-audio": {
          data: {
            facts: { durationSeconds: 12 },
            peaks: null,
            transcript: { reason: "no_audio", status: "skipped" },
          },
        },
      });

      yield* Effect.promise(() => run());

      expect(fakeStep.names()).toEqual([
        "load card",
        "generate renderables",
        "generate metadata",
        "emit completion",
        "report complete",
      ]);
      const frame = ops.calls.find((call) => call.op === "extract-video-frame");
      const metadata = ops.calls.find(
        (call) => call.op === "generate-image-metadata"
      );
      expect(metadata?.params.sourceKey).toBe(frame?.params.destinationKey);
    })
  );

  it.live("a silent video isn't sent to be transcribed", () =>
    Effect.gen(function* () {
      const card = makeCard({
        fileKey: "users/x/cards/c/file/a.mp4",
        fileMetadata: { fileName: "a.mp4", mimeType: "video/mp4" },
        type: "video",
      });
      const { ops, run } = setup(card, {
        "extract-video-frame": {
          data: {
            durationSeconds: 12,
            facts: { hasAudio: false, hasVideo: true },
            originalHeight: 720,
            originalWidth: 1280,
            palette: [],
            scrub: null,
          },
        },
        "generate-image-metadata": {
          data: { summary: "A demo", tags: ["demo"] },
        },
      });

      yield* Effect.promise(() => run());

      expect(ops.opsCalled()).not.toContain("process-audio");
      expect(card?.aiSummary).toBe("A demo");
      expect(card?.processingStatus?.metadata?.status).toBe("completed");
    })
  );

  it.live("a video waits out a busy renderer within the same step", () =>
    Effect.gen(function* () {
      const card = makeCard({
        fileKey: "users/x/cards/c/file/a.mp4",
        fileMetadata: { fileName: "a.mp4", mimeType: "video/mp4" },
        type: "video",
      });
      let asked = 0;
      const { run } = setup(card, {
        "extract-video-frame": () => {
          asked += 1;
          return asked === 1
            ? {
                throws: new FilesOpError({
                  code: "RENDERER_UNAVAILABLE",
                  detail: "renderer_unavailable:busy:Another job is running",
                  retryable: true,
                }),
              }
            : {
                data: {
                  durationSeconds: 12,
                  facts: { hasAudio: false, hasVideo: true },
                  originalHeight: 720,
                  originalWidth: 1280,
                  palette: [],
                  scrub: null,
                },
              };
        },
        "generate-image-metadata": {
          data: { summary: "A demo", tags: ["demo"] },
        },
      });

      yield* Effect.promise(() => run());

      expect(asked).toBe(2);
      expect(card?.thumbnailKey).toBeTruthy();
      expect(card?.processingStatus?.renderables?.status).toBe("completed");
    })
  );

  it.live("an audio card: its transcript becomes the metadata", () =>
    Effect.gen(function* () {
      const card = makeCard({
        fileKey: "users/x/cards/c/file/a.m4a",
        fileMetadata: { fileName: "a.m4a", mimeType: "audio/mp4" },
        type: "audio",
      });
      const { fakeStep, run } = setup(card, {
        "generate-text-metadata": textMetadataAnswer(["podcast"]),
        "process-audio": {
          data: {
            facts: { durationSeconds: 95 },
            peaks: null,
            transcript: {
              status: "completed",
              text: "Welcome to the show about gardens.",
            },
          },
        },
      });

      yield* Effect.promise(() => run());

      expect(fakeStep.names()).toEqual([
        "load card",
        "classify",
        "generate metadata",
        "emit completion",
        "report complete",
      ]);
      expect(card.aiTranscript).toBe("Welcome to the show about gardens.");
      expect(card.aiTags).toEqual(["podcast"]);
    })
  );

  it.live("a document card: metadata and renderables run side by side", () =>
    Effect.gen(function* () {
      const card = makeCard({
        fileKey: "users/x/cards/c/file/a.pdf",
        fileMetadata: { fileName: "a.pdf", mimeType: "application/pdf" },
        processingStatus: {
          classify: { status: "completed" },
          metadata: { status: "pending" },
          renderables: { status: "pending" },
        },
        type: "document",
      });
      let renderStarted: () => void = () => undefined;
      const rendering = new Promise<void>((resolve) => {
        renderStarted = resolve;
      });
      let metadataStarted: () => void = () => undefined;
      const generating = new Promise<void>((resolve) => {
        metadataStarted = resolve;
      });
      const answers = createFakeOps({
        "generate-text-metadata": textMetadataAnswer(["report"]),
        inspect: {
          data: {
            facts: { pageCount: 1 },
            text: "Quarterly report for the freight team",
          },
        },
        "render-pdf-thumbnail": { data: { height: 1100, width: 850 } },
      });
      const gatedOps: typeof answers.ops = (spec) =>
        Effect.gen(function* () {
          if (spec.op === "generate-text-metadata") {
            metadataStarted();
            yield* Effect.promise(() => rendering);
          }
          if (spec.op === "render-pdf-thumbnail") {
            renderStarted();
            yield* Effect.promise(() => generating);
          }
          return yield* answers.ops(spec);
        });
      const backend = createCardVault(card);
      const fakeStep = createFakeStep();
      const env = testEnv();
      yield* Effect.promise(() =>
        runStep(
          runCardProcessing(
            {
              env,
              instanceId: `card-${CARD_ID}-1`,
              params: {
                cardId: CARD_ID,
                vault: TEST_VAULT,
                rev: 1,
              },
              step: fakeStep.step,
            },
            testDeps(env, backend.binding, gatedOps)
          )
        )
      );

      expect(fakeStep.names()).toContain("generate metadata");
      expect(fakeStep.names()).toContain("generate renderables");
      expect(card.thumbnailKey).toBeString();
      expect(card.aiTags).toEqual(["report"]);
      expect(backend.callsTo("saveDocumentText")).toHaveLength(1);
    })
  );

  it.live(
    "a failed metadata step waits for the renderables beside it before the run reports",
    () =>
      Effect.gen(function* () {
        const card = makeCard({
          fileKey: "users/x/cards/c/file/a.pdf",
          fileMetadata: { fileName: "a.pdf", mimeType: "application/pdf" },
          processingStatus: {
            classify: { status: "completed" },
            metadata: { status: "pending" },
            renderables: { status: "pending" },
          },
          type: "document",
        });
        let release: () => void = () => undefined;
        const rendering = new Promise<void>((resolve) => {
          release = resolve;
        });
        const answers = createFakeOps({
          inspect: { data: { text: "" } },
          "render-pdf-thumbnail": { data: { height: 1100, width: 850 } },
        });
        const gatedOps: typeof answers.ops = (spec) =>
          Effect.gen(function* () {
            if (spec.op === "render-pdf-thumbnail") {
              yield* Effect.promise(() => rendering);
            }
            return yield* answers.ops(spec);
          });
        const broken = Object.assign(new Error("metadata broke"), {
          name: "NonRetryableError",
        });
        const fakeStep = createFakeStep({
          failures: { "generate metadata": { error: broken, times: 1 } },
        });
        const backend = createCardVault(card);
        const env = testEnv();
        const running = runStep(
          runCardProcessing(
            {
              env,
              instanceId: `card-${CARD_ID}-1`,
              params: {
                cardId: CARD_ID,
                vault: TEST_VAULT,
                rev: 1,
              },
              step: fakeStep.step,
            },
            testDeps(env, backend.binding, gatedOps)
          )
        );
        setTimeout(release, 20);

        expect(yield* failureText(Effect.promise(() => running))).toContain(
          "metadata broke"
        );
        const names = fakeStep.names();
        expect(names).toContain("generate renderables");
        expect(names.indexOf("generate renderables")).toBeLessThan(
          names.indexOf("report errored")
        );
        expect(card.thumbnailKey).toBeString();
        expect(card.processingStatus?.renderables?.status).toBe("completed");
        expect(reported(backend)).toEqual(["errored"]);
      })
  );

  it.live(
    "Workers AI capacity retries the metadata step 30 s longer each time",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        const card = makeCard({ content: "Busy day" });
        const { fakeStep, run } = setup(card, {
          "generate-text-metadata": () => {
            calls += 1;
            return calls <= 2
              ? { throws: opError("AI_CAPACITY") }
              : textMetadataAnswer(["busy"]);
          },
        });

        yield* Effect.promise(() => run());

        expect(
          fakeStep.delays.filter((delay) => delay.name === "generate metadata")
        ).toEqual([
          { attempt: 1, delay: "30 seconds", name: "generate metadata" },
          { attempt: 2, delay: "60 seconds", name: "generate metadata" },
        ]);
        expect(card.aiTags).toEqual(["busy"]);
      })
  );

  it.live(
    "capacity that outlasts the retries leaves the card to the backfill",
    () =>
      Effect.gen(function* () {
        const card = makeCard({ content: "Still busy" });
        const { fakeStep, run } = setup(card, {
          "generate-text-metadata": {
            throws: opError("AI_CAPACITY"),
          },
        });

        const result = yield* Effect.promise(() => run());

        expect(
          fakeStep.records.find((record) => record.name === "generate metadata")
        ).toMatchObject({ attempts: AI_CAPACITY_RETRIES + 1, outcome: "ok" });
        expect(result).toMatchObject({ metadata: { mode: "deferred" } });
        expect(card.processingStatus?.metadata?.status).toBe("pending");
        expect(card.aiTags).toBeUndefined();
      })
  );

  it.live("AI paused defers to the backfill", () =>
    Effect.gen(function* () {
      const card = makeCard({ content: "Paused" });
      const { ops, run } = setup(card, {}, { aiPaused: true });
      yield* Effect.promise(() => run());
      expect(ops.calls).toEqual([]);
      expect(card.processingStatus?.metadata?.status).toBe("pending");
    })
  );

  it.live(
    "a run whose revision was replaced before it started writes nothing",
    () =>
      Effect.gen(function* () {
        const card = makeCard({ content: "Edited", processingRev: 2 });
        const { backend, fakeStep, run } = setup(card, {}, { rev: 1 });

        expect(yield* Effect.promise(() => run())).toEqual({
          mode: "skipped",
          reason: "superseded",
        });
        expect(fakeStep.names()).toEqual(["load card", "report complete"]);
        expect(
          backend.calls.filter(
            (call) =>
              call.kind === "mutation" && call.name !== "completeDispatch"
          )
        ).toEqual([]);
      })
  );

  it.live("an edit during the run stops it before its next write", () =>
    Effect.gen(function* () {
      const card = makeCard({ content: "Being edited" });
      const { backend, run } = setup(card, {
        "generate-text-metadata": () => {
          card.processingRev = 2;
          return textMetadataAnswer();
        },
      });

      expect(yield* Effect.promise(() => run())).toEqual({
        mode: "skipped",
        reason: "superseded",
      });
      expect(card.aiTags).toBeUndefined();
      expect(backend.callsTo("updateCardAI")).toHaveLength(1);
      expect(reported(backend)).toEqual(["complete"]);
    })
  );

  it.live("a card deleted before the run starts is skipped", () =>
    Effect.gen(function* () {
      const { backend, run } = setup(null, {});
      expect(yield* Effect.promise(() => run())).toEqual({
        mode: "skipped",
        reason: "card_missing",
      });
      expect(reported(backend)).toEqual(["complete"]);
    })
  );

  it.live("a failing stage reports the run errored", () =>
    Effect.gen(function* () {
      const card = makeCard({ content: "Notes about typography" });
      const { backend, run } = setup(card, {
        "generate-text-metadata": { throws: new Error("model down") },
      });

      expect(yield* failureText(Effect.promise(() => run()))).toContain(
        "model down"
      );
      expect(reported(backend)).toEqual(["errored"]);
    })
  );
});

describe("archive page", () => {
  const ARCHIVED_AT = Date.UTC(2026, 9, 1);
  const SNAPSHOT_KEY = `users/x/cards/upload-pending-v2/page-snapshot/${"a".repeat(8)}`;

  const processedLink = (fields: Partial<FakeCard> = {}) =>
    makeCard({
      content: "https://example.com/article",
      metadata: {
        linkPreview: {
          status: "success",
          title: "A good article",
          url: "https://example.com/article",
        },
      },
      metadataStatus: "completed",
      processingStatus: {
        archive: { status: "pending" },
        categorize: { status: "completed" },
        classify: { status: "completed" },
        metadata: { status: "completed" },
        renderables: { status: "completed" },
      },
      type: "link",
      url: "https://example.com/article",
      ...fields,
    });

  const archiveCalls = (ops: ReturnType<typeof setup>["ops"]) =>
    ops.calls.filter((call) => call.op === "archive-page");

  it.live(
    "comes after a link's completion, and records the copy under a key registered first",
    () =>
      Effect.gen(function* () {
        const card = makeCard({
          content: "https://example.com/article",
          processingStatus: {
            archive: { status: "pending" },
            categorize: { status: "pending" },
            classify: { status: "pending" },
            metadata: { status: "pending" },
            renderables: { status: "completed" },
          },
          metadataStatus: "pending",
          type: "link",
          url: "https://example.com/article",
        });
        const { backend, fakeStep, ops, run } = setup(card, {
          "capture-screenshot": { data: { height: 900, width: 1440 } },
          "extract-image-text": { data: { text: "" } },
          "fetch-link-page": yield* linkPage(),
          "generate-link-metadata": textMetadataAnswer(["article"]),
        });

        yield* Effect.promise(() => run());

        expect(fakeStep.names().slice(-5)).toEqual([
          "archive page",
          "capture screenshot",
          "read link image text",
          "extract article",
          "report complete",
        ]);
        const [call] = archiveCalls(ops);
        const key = call?.params.destinationKey as string;
        expect(key).toEndWith("/page-archive/r1-archive.html");
        expect(call?.params).toMatchObject({
          url: "https://example.com/article",
        });
        expect(call?.params.snapshotKey).toBeUndefined();
        expect(
          backend
            .callsTo("registerObject")
            .map((registered) => registered.args.key)
        ).toContain(key);
        expect(card.pageArchive).toMatchObject({
          bytes: 2048,
          kind: "full",
          source: "server",
          sourceUrl: "https://example.com/article",
          storageKey: key,
        });
        expect(stageHistory(backend.stageWrites, "archive")).toEqual([
          "in_progress",
          "completed",
        ]);
      })
  );

  it.live("uses the extension's snapshot, then lets it go", () =>
    Effect.gen(function* () {
      const card = processedLink({
        pendingPageSnapshotAt: ARCHIVED_AT,
        pendingPageSnapshotKey: SNAPSHOT_KEY,
      });
      const { ops, run } = setup(card, {}, { archiveOnly: true });

      yield* Effect.promise(() => run());

      expect(archiveCalls(ops)[0]?.params.snapshotKey).toBe(SNAPSHOT_KEY);
      expect(card.pageArchive).toMatchObject({ source: "extension" });
      expect(card.pendingPageSnapshotKey).toBeUndefined();
    })
  );

  it.live(
    "a page the fetcher can't have fails the stage at once, and the run completes",
    () =>
      Effect.gen(function* () {
        const card = processedLink();
        const { backend, ops, run } = setup(
          card,
          {
            "archive-page": { data: { reason: "blocked_url", stored: false } },
          },
          { archiveOnly: true }
        );

        yield* Effect.promise(() => run());

        expect(archiveCalls(ops)).toHaveLength(1);
        expect(card.processingStatus?.archive).toMatchObject({
          error: "blocked_url",
          status: "failed",
        });
        expect(card.pageArchive).toBeUndefined();
        expect(reported(backend)).toEqual(["complete"]);
      })
  );

  it.live(
    "a site that is briefly down is asked again 30 seconds later, and its page saved",
    () =>
      Effect.gen(function* () {
        const card = processedLink();
        let calls = 0;
        const { fakeStep, ops, run } = setup(
          card,
          {
            "archive-page": (params) => {
              calls += 1;
              return calls === 1
                ? { data: { reason: "http_error", status: 503, stored: false } }
                : archivedPage(params);
            },
          },
          { archiveOnly: true }
        );

        yield* Effect.promise(() => run());

        expect(archiveCalls(ops)).toHaveLength(2);
        expect(
          fakeStep.delays
            .filter((delay) => delay.name === "archive page")
            .map((delay) => delay.delay)
        ).toEqual(["30 seconds"]);
        expect(card.pageArchive).toMatchObject({ kind: "full" });
        expect(card.processingStatus?.archive?.status).toBe("completed");
      })
  );

  it.live(
    "a busy fetcher is retried three times, then the stage fails and the card completes",
    () =>
      Effect.gen(function* () {
        const card = makeCard({
          content: "https://example.com/article",
          processingStatus: {
            archive: { status: "pending" },
            categorize: { status: "pending" },
            classify: { status: "pending" },
            metadata: { status: "pending" },
            renderables: { status: "completed" },
          },
          metadataStatus: "pending",
          type: "link",
          url: "https://example.com/article",
        });
        const { backend, fakeStep, ops, run } = setup(card, {
          "archive-page": {
            throws: new Error("files_worker_error:RENDERER_UNAVAILABLE:503:wf"),
          },
          "capture-screenshot": { data: { height: 900, width: 1440 } },
          "extract-image-text": { data: { text: "" } },
          "fetch-link-page": yield* linkPage(),
          "generate-link-metadata": textMetadataAnswer(["article"]),
        });

        const result = yield* Effect.promise(() => run());

        expect(archiveCalls(ops)).toHaveLength(4);
        expect(archiveCalls(ops).map((call) => call.params.lean)).toEqual([
          undefined,
          undefined,
          true,
          true,
        ]);
        expect(
          fakeStep.delays
            .filter((delay) => delay.name === "archive page")
            .map((delay) => delay.delay)
        ).toEqual(["30 seconds", "30 seconds", "30 seconds"]);
        expect(fakeStep.names().slice(-6)).toEqual([
          "archive page",
          "mark archive failed",
          "capture screenshot",
          "read link image text",
          "extract article",
          "report complete",
        ]);
        expect(card.processingStatus?.archive).toMatchObject({
          error: "unreachable",
          status: "failed",
        });
        expect(card.processingStatus?.metadata?.status).toBe("completed");
        expect(result).toMatchObject({ mode: "completed" });
        expect(reported(backend)).toEqual(["complete"]);
      })
  );

  it.live(
    "a card edited while it archives: the copy is deleted and the run ends as replaced",
    () =>
      Effect.gen(function* () {
        const card = processedLink();
        const { ops, run } = setup(
          card,
          {
            "archive-page": (params) => {
              card.processingRev = 2;
              return archivedPage(params);
            },
            "delete-object": { data: { deleted: true } },
          },
          { archiveOnly: true }
        );

        const result = yield* Effect.promise(() => run());

        const written = archiveCalls(ops)[0]?.params.destinationKey;
        expect(
          ops.calls
            .filter((call) => call.op === "delete-object")
            .map((call) => call.params.key)
        ).toEqual([written]);
        expect(card.pageArchive).toBeUndefined();
        expect(result).toEqual({ mode: "skipped", reason: "superseded" });
      })
  );
});

describe("article steps", () => {
  const CAPTURED_AT = Date.UTC(2026, 9, 1);
  const ARCHIVE_KEY = "users/x/cards/k/page-archive/r1-archive.html";

  const archivedLink = (fields: Partial<FakeCard> = {}) =>
    makeCard({
      content: "https://example.com/article",
      metadata: {
        linkPreview: {
          status: "success",
          title: "A good article",
          url: "https://example.com/article",
        },
      },
      metadataStatus: "completed",
      aiSummary: "From the page's details",
      aiTags: ["kept"],
      pageArchive: {
        bytes: 2048,
        capturedAt: CAPTURED_AT,
        kind: "full",
        source: "server",
        sourceUrl: "https://example.com/article",
        storageKey: ARCHIVE_KEY,
      },
      processingStatus: {
        archive: { status: "completed" },
        article: { status: "pending" },
        categorize: { status: "completed" },
        classify: { status: "completed" },
        metadata: { status: "completed" },
        renderables: { status: "completed" },
      },
      type: "link",
      url: "https://example.com/article",
      ...fields,
    });

  const MARKDOWN = "## Gardens\n\nPlant in spring. ![A rose](teak-image:0)";

  const anArticle = (wordCount: number): OpAnswer => ({
    data: {
      byline: "Ada",
      images: [
        {
          base64: btoa("WEBP-BYTES"),
          bytes: 10,
          contentType: "image/webp",
        },
      ],
      kind: "article",
      lang: "en",
      markdown: MARKDOWN,
      title: "Gardens",
      truncated: false,
      wordCount,
    },
  });

  it.live(
    "an article-only run extracts the article, stores it by content and summarizes it",
    () =>
      Effect.gen(function* () {
        const card = archivedLink();
        const bucket = new FakeBucket();
        const { backend, fakeStep, ops, run } = setup(
          card,
          {
            "extract-article": anArticle(640),
            "generate-link-metadata": textMetadataAnswer(
              ["new", "tags"],
              "From the article"
            ),
          },
          { articleOnly: true, bucket }
        );

        const result = yield* Effect.promise(() => run());

        expect(fakeStep.names()).toEqual([
          "load card",
          "extract article",
          "summarize article",
          "report complete",
        ]);
        expect(result).toEqual({ article: "article", mode: "article_only" });
        const [saved] = backend.callsTo("saveArticleText");
        const textKey = saved?.args.textKey as string;
        expect(textKey).toMatch(
          /\/k57card0+1\/article-text\/r1-[a-f0-9]{64}\.md$/u
        );
        const article = saved?.args.article as { imageKeys: string[] };
        const imageKeys = article.imageKeys;
        expect(imageKeys).toHaveLength(1);
        expect(imageKeys[0]).toMatch(
          /\/article-image\/r1-[a-f0-9]{64}\.webp$/u
        );
        expect(saved?.args).toMatchObject({
          article: {
            byline: "Ada",
            lang: "en",
            title: "Gardens",
            wordCount: 640,
          },
          charCount: Array.from("Gardens\n\nPlant in spring. A rose").length,
          searchText: "Gardens\n\nPlant in spring. A rose",
          truncated: false,
        });
        const registered = backend
          .callsTo("registerObject")
          .map((call) => call.args.key);
        expect(registered).toEqual([imageKeys[0], textKey]);
        expect(
          new TextDecoder().decode(bucket.objects.get(textKey)?.bytes)
        ).toBe(MARKDOWN);
        expect(card.aiSummary).toBe("From the article");
        expect(card.aiTags).toEqual(["kept"]);
        const prompt = String(
          ops.calls.find((call) => call.op === "generate-link-metadata")?.params
            .prompt
        );
        expect(prompt).toContain("Article: Gardens");
        expect(stageHistory(backend.stageWrites, "article")).toEqual([
          "in_progress",
          "completed",
        ]);
      })
  );

  it.live(
    "a highlighted link keeps its copy and article on Refresh details and on a re-save",
    () =>
      Effect.gen(function* () {
        const extracted = {
          extractedAt: CAPTURED_AT + 1000,
          imageKeys: [],
          readingMinutes: 3,
          status: "ready",
          textKey: "users/x/cards/k/article-text/r1-old.md",
          wordCount: 640,
        };
        const refreshed = archivedLink({
          article: extracted,
          hasHighlights: true,
          highlightCount: 2,
          processingRev: 2,
        });
        const refresh = setup(
          refreshed,
          {},
          { archiveOnly: true, refresh: true, rev: 2 }
        );
        expect(yield* Effect.promise(() => refresh.run())).toEqual({
          archive: "skipped:frozen",
          article: "skipped:frozen",
          mode: "archive_only",
        });
        expect(refresh.ops.opsCalled()).toEqual([]);
        expect(refreshed.pageArchive).toMatchObject({
          storageKey: ARCHIVE_KEY,
        });
        expect(refreshed.article).toEqual(extracted);

        const resaved = archivedLink({
          article: extracted,
          hasHighlights: true,
          highlightCount: 1,
          pendingPageSnapshotAt: CAPTURED_AT + 5000,
          pendingPageSnapshotKey: `users/x/cards/upload-pending-v2/page-snapshot/${"b".repeat(8)}`,
        });
        const resave = setup(resaved, {}, { archiveOnly: true });
        expect(yield* Effect.promise(() => resave.run())).toEqual({
          archive: "skipped:frozen",
          article: "skipped:frozen",
          mode: "archive_only",
        });
        expect(resave.ops.opsCalled()).toEqual([]);
        expect(resaved.pageArchive).toMatchObject({ storageKey: ARCHIVE_KEY });

        const plain = archivedLink({ article: extracted, processingRev: 2 });
        const unfrozen = setup(
          plain,
          { "extract-article": anArticle(150) },
          { archiveOnly: true, refresh: true, rev: 2 }
        );
        yield* Effect.promise(() => unfrozen.run());
        expect(unfrozen.ops.opsCalled()).toContain("archive-page");
      })
  );
});
