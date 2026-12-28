import { describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { MAX_AI_METADATA_INPUT_CHARS } from "../../protocol";
import {
  createCardVault,
  createFakeOps,
  makeCard,
  type OpAnswer,
  runStep,
  testDeps,
  testEnv,
  testJob,
} from "../../test/cardProcessingKit";
import { opError } from "../../test/opsHarness";
import { createWorkflowTelemetry } from "../telemetry";
import {
  generateLinkMetadata,
  generateTextMetadata,
  isAiMetadataDeferredError,
  isAiProviderCapacityError,
  normalizeAiTags,
  sanitizeTranscript,
} from "./aiMetadata";

const setup = (answer: OpAnswer) => {
  const fakes = createFakeOps({
    "generate-link-metadata": answer,
    "generate-text-metadata": answer,
  });
  const env = testEnv({ POSTHOG_PROJECT_TOKEN: "phc_test" });
  const backend = createCardVault(makeCard());
  const job = testJob(env, testDeps(env, backend.binding, fakes.ops));
  const events: Record<string, unknown>[] = [];
  const telemetry = createWorkflowTelemetry(env, {
    fetch: ((_url: RequestInfo | URL, init?: RequestInit) => {
      for (const event of JSON.parse(String(init?.body)).batch) {
        events.push({ event: event.event, ...event.properties });
      }
      return Promise.resolve(Response.json({ status: 1 }));
    }) as typeof fetch,
  });
  return { events, fakes, job, telemetry };
};

describe("AI metadata generation", () => {
  it.live("sends bounded prompts and records each call without its text", () =>
    Effect.gen(function* () {
      const { events, fakes, job, telemetry } = setup({
        data: {
          summary: "Useful.",
          tags: ["Design", "design"],
          usage: { inputTokens: 18, outputTokens: 7 },
          validationRetryCount: 1,
        },
      });
      const oversized = "x".repeat(MAX_AI_METADATA_INPUT_CHARS * 2);

      expect(
        yield* Effect.promise(() =>
          runStep(generateTextMetadata(job, telemetry, oversized, "Title"))
        )
      ).toEqual({
        aiSummary: "Useful.",
        aiTags: ["design"],
      });
      expect(
        yield* Effect.promise(() =>
          runStep(
            generateLinkMetadata(
              job,
              telemetry,
              oversized,
              "https://example.com"
            )
          )
        )
      ).toEqual({ aiSummary: "Useful.", aiTags: ["design"] });
      yield* telemetry.flush;

      expect(
        fakes.calls.map((call) => (call.params.prompt as string).length)
      ).toEqual([MAX_AI_METADATA_INPUT_CHARS, MAX_AI_METADATA_INPUT_CHARS]);
      expect(events).toMatchObject([
        {
          $ai_input_tokens: 18,
          $ai_is_error: false,
          $ai_output_tokens: 7,
          $ai_provider: "cloudflare",
          $ai_span_name: "teak.ai.metadata.text",
          $ai_total_cost_usd: expect.any(Number),
          $ai_trace_id: job.cardId,
          event: "$ai_generation",
        },
        { $ai_span_name: "teak.ai.metadata.link" },
      ]);
      expect(JSON.stringify(events)).not.toContain("Useful.");
      expect(JSON.stringify(events)).not.toContain("xxxx");
    })
  );

  test.each([
    ["zh-CN", "zh"],
    ["us", undefined],
  ])("the op's language %p arrives as aiLanguage %p", (language, expected) =>
    runTest(
      Effect.gen(function* () {
        const { job, telemetry } = setup({
          data: {
            summary: "디자인 노트.",
            tags: ["디자인"],
            validationRetryCount: 0,
            ...(language === undefined ? {} : { language }),
          },
        });
        expect(
          yield* Effect.promise(() =>
            runStep(generateTextMetadata(job, telemetry, "디자인"))
          )
        ).toEqual({
          aiSummary: "디자인 노트.",
          aiTags: ["디자인"],
          ...(expected ? { aiLanguage: expected } : {}),
        });
      })
    )
  );

  test.each([
    {
      answer: {
        throws: Object.assign(opError("AI_CAPACITY"), {
          aiFacts: { usage: { inputTokens: 24, outputTokens: 6 } },
        }),
      },
      capacity: true,
      name: "Workers AI capacity",
      tokens: true,
    },
    {
      answer: { data: { summary: "Invalid", tags: [42] } },
      capacity: false,
      name: "a malformed success",
      tokens: false,
    },
  ])("defers $name, recorded as an error", (row) =>
    runTest(
      Effect.gen(function* () {
        const { events, job, telemetry } = setup(row.answer as OpAnswer);
        const failure = yield* Effect.promise(() =>
          runStep(generateTextMetadata(job, telemetry, "Text")).catch(
            (error: unknown) => error
          )
        );
        yield* Effect.promise(() => Effect.runPromise(telemetry.flush));
        expect(events).toMatchObject([{ $ai_is_error: true }]);
        if (row.tokens) {
          expect(events[0]).toMatchObject({
            $ai_input_tokens: 24,
            $ai_output_tokens: 6,
          });
        } else {
          expect(events[0]?.$ai_input_tokens).toBeUndefined();
        }
        expect(isAiMetadataDeferredError(failure)).toBe(true);
        expect(isAiProviderCapacityError(failure)).toBe(row.capacity);
      })
    )
  );

  test("tells provider capacity from validation failures by the op's code", () => {
    const capacity = opError("AI_CAPACITY");
    const invalid = opError("AI_INVALID_OUTPUT");
    expect(isAiProviderCapacityError(capacity)).toBe(true);
    expect(isAiProviderCapacityError(invalid)).toBe(false);
    expect(isAiMetadataDeferredError(invalid)).toBe(true);
    expect(
      isAiProviderCapacityError(
        new Error(`NonRetryableError: ${capacity.message}`)
      )
    ).toBe(true);
    expect(
      isAiProviderCapacityError(
        new Error("Rate limit reached on tokens per day (TPD), status code 429")
      )
    ).toBe(false);
    expect(isAiMetadataDeferredError(opError("INTERNAL"))).toBe(false);
    expect(isAiMetadataDeferredError(new Error("socket hang up"))).toBe(false);
  });
});

describe("normalizeAiTags", () => {
  test("keeps CJK, accented and Hangul tags as they are", () => {
    expect(
      normalizeAiTags([
        "デザイン",
        " 设计 ",
        "디자인",
        "Diseño",
        "DISEÑO",
        "Ölçü",
      ])
    ).toEqual(["デザイン", "设计", "디자인", "diseño", "ölçü"]);
  });

  test("drops the reserved tags that would hide a card", () => {
    expect(
      normalizeAiTags([
        "SECRET",
        " secret",
        "Hidden ",
        "beach",
        "secrets",
        "秘密",
      ])
    ).toEqual(["beach", "secrets", "秘密"]);
  });
});

describe("sanitizeTranscript", () => {
  test("drops Whisper's Amara.org credit on short audio", () => {
    expect(
      sanitizeTranscript("Subtitles by the Amara.org community", {
        durationSeconds: 8,
      })
    ).toBeNull();
  });

  test.each([
    ["Thanks for watching! Bye.", undefined, null],
    ["Welcome to the show.", 5, "Welcome to the show."],
  ])("%p over %p seconds becomes %p", (text, durationSeconds, expected) => {
    expect(sanitizeTranscript(text, { durationSeconds })).toBe(expected);
  });
});
