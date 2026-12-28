import { test } from "bun:test";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  createCardVault,
  createFakeOps,
  type FakeCard,
  makeCard,
  runStep,
  testDeps,
  testEnv,
  testJob,
  USER_ID,
} from "../../test/cardProcessingKit";
import { TEST_VAULT } from "../../test/fakeVault";
import { filesOp } from "../filesOps";
import { classifyCard } from "./classification";
import type { CardJob } from "./context";

const NO_DECISION = {
  decision: null,
  model: "@cf/cloudflare/clef-flash",
  version: 1,
};

const RECORD = "recordClassification";

const classify = Effect.fnUntraced(function* (
  fields: Record<string, unknown> | null
) {
  const card = fields
    ? ({ id: "c1", userId: USER_ID, ...fields } as unknown as FakeCard)
    : null;
  const backend = createCardVault(card);
  const env = testEnv();
  const job: CardJob = {
    cardId: (card?.id ?? "c1") as CardJob["cardId"],
    deps: testDeps(
      env,
      backend.binding,
      createFakeOps({ "decide-card-type": { data: NO_DECISION } }).ops
    ),
    env,
    origin: { vault: TEST_VAULT },
    rev: 0,
  };
  const result = yield* Effect.promise(() => runStep(classifyCard(job)));
  const recorded = backend.callsTo(RECORD).map((call) => call.args);
  const writes = backend.calls
    .filter((call) => call.kind === "mutation")
    .map((call) => call.args);
  return { recorded, result, writes };
});

const typeOf = Effect.fnUntraced(function* (fields: Record<string, unknown>) {
  const { result } = yield* classify(fields);
  if (result.mode !== "completed") {
    throw new Error(`expected a completed classification, got ${result.mode}`);
  }
  return result.type;
});

describe("classification step", () => {
  it.live("skips a card deleted before classification", () =>
    Effect.gen(function* () {
      const { recorded, result } = yield* classify(null);
      expect(result).toEqual({ mode: "skipped" });
      expect(recorded).toEqual([]);
    })
  );

  it.live("a saved quote stays a quote, recording only its confidence", () =>
    Effect.gen(function* () {
      const { recorded, result } = yield* classify({
        content: "to be or not to be",
        processingStatus: { classify: { status: "pending" } },
        type: "quote",
      });
      expect(result).toMatchObject({ confidence: 0.95, type: "quote" });
      expect(recorded).toEqual([{ cardId: "c1", confidence: 0.95 }]);
    })
  );

  it.live("a quote with a URL is re-classified as a link", () =>
    Effect.gen(function* () {
      const { recorded } = yield* classify({
        type: "quote",
        url: "https://example.com",
      });
      expect(recorded).toEqual([
        { cardId: "c1", confidence: 0.9, type: "link" },
      ]);
    })
  );

  test.each([
    ["a quote with a file", { fileKey: "f1", type: "quote" }, "document"],
    ["quoted content", { content: '"This is a quote" - Author' }, "quote"],
    ["a Markdown blockquote", { content: "> This is a blockquote" }, "text"],
    [
      "an image MIME type",
      { fileMetadata: { mimeType: "image/png" } },
      "image",
    ],
    ["a video MIME type", { fileMetadata: { mimeType: "video/mp4" } }, "video"],
    [
      "an audio MIME type",
      { fileMetadata: { mimeType: "audio/mpeg" } },
      "audio",
    ],
    [
      "a Word document",
      {
        fileMetadata: {
          mimeType:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        },
      },
      "document",
    ],
    [
      "a duration with dimensions",
      { fileMetadata: { duration: 120, height: 1080, width: 1920 } },
      "video",
    ],
    [
      "a URL to an image file",
      { url: "https://example.com/image.png" },
      "link",
    ],
    [
      "a URL to an image file with a note",
      { content: "Check out this image", url: "https://example.com/image.png" },
      "image",
    ],
    [
      "a bare URL saved as text",
      {
        content: "https://example.com",
        type: "text",
        url: "https://example.com",
      },
      "link",
    ],
    [
      "palette words beside a URL",
      { content: "palette colors red green blue", url: "https://example.com" },
      "link",
    ],
    [
      "Markdown whose heading looks like a hex",
      { content: "# Heading\n\n- [ ] task\n\n| A | B |\n| - | - |\n| 1 | 2 |" },
      "text",
    ],
  ])("%s is classified as %s", (_name, fields, expected) =>
    Effect.runPromise(
      Effect.gen(function* () {
        expect(yield* typeOf(fields)).toBe(expected);
      })
    )
  );

  test.each([
    "https://www.example.com/report.pdf",
    "https://example.com/report.pdf?utm_source=newsletter",
  ])("a link saved as %p, a form of its PDF URL, stays a link", (content) =>
    Effect.runPromise(
      Effect.gen(function* () {
        // The backend saved it as a bare link (isBareLinkContent), so classification
        // must not turn it into a document.
        expect(
          yield* typeOf({
            content,
            type: "link",
            url: "https://example.com/report.pdf",
          })
        ).toBe("link");
      })
    )
  );

  describe("palettes", () => {
    it.live(
      "a list of hex colors is a palette with the rules' confidence",
      () =>
        Effect.gen(function* () {
          const { result } = yield* classify({
            content: "#ff0000 #00ff00 #0000ff",
          });
          expect(result).toMatchObject({ confidence: 0.88, type: "palette" });
        })
    );

    test.each([
      "#2050D0",
      "red green blue",
      "rgb(255, 87, 51)",
      "--bg-primary: #FF5733",
      "Use #0F4C81 for headings and #FF5500 for buttons",
      "#ff00aa, #00ffaa, rgb(0, 10, 20)",
    ])("%p is a palette", (content) =>
      Effect.runPromise(
        Effect.gen(function* () {
          expect(yield* typeOf({ content })).toBe("palette");
        })
      )
    );

    test.each([
      "My brand colors palette",
      "Bathroom ideas: dark green tiles, oak shelves, brass taps.",
      "Follow up on issue #123 before Friday",
      "#123, #456",
      "Use rgb(255, 87, 51) for buttons",
    ])("prose %p stays text", (content) =>
      Effect.runPromise(
        Effect.gen(function* () {
          expect(yield* typeOf({ content, type: "text" })).toBe("text");
        })
      )
    );

    it.live("multi-word colour names are stored as the colours they name", () =>
      Effect.gen(function* () {
        const { writes } = yield* classify({
          content: "light blue, dark green, mint cream",
          type: "text",
        });
        const colors = writes.find((args) => args.colors)?.colors as Array<{
          hex: string;
        }>;
        expect(colors.map((color) => color.hex)).toEqual([
          "#ADD8E6",
          "#006400",
          "#F5FFFA",
        ]);
      })
    );

    it.live("a long comma-separated note is classified without stalling", () =>
      Effect.gen(function* () {
        const startedAt = performance.now();
        expect(
          yield* typeOf({ content: "a,".repeat(100_000), type: "text" })
        ).toBe("text");
        expect(performance.now() - startedAt).toBeLessThan(1000);
      })
    );
  });
});

describe("card type review by Clef", () => {
  const review = Effect.fnUntraced(function* (
    fields: { content: string; type?: string; url?: string },
    options: {
      choice?: string | Error;
      gate?: string;
      probability?: number;
    } = {}
  ) {
    const card = makeCard({ ...fields, type: fields.type ?? "text" });
    const backend = createCardVault(card);
    const aiCalls: Record<string, unknown>[] = [];
    const env = testEnv({
      ...(options.gate === "paused" ? { AI_PAUSED: "true" } : {}),
      AI: {
        run: (_model: string, args: Record<string, unknown>) => {
          aiCalls.push(args);
          const { choice = "text", probability = 0.95 } = options;
          if (choice instanceof Error) {
            return Promise.reject(choice);
          }
          const others = ["text", "quote", "palette"].filter(
            (option) => option !== choice
          );
          return Promise.resolve({
            model: "clef-flash",
            answers: {
              type: {
                type: "choice",
                choice,
                confidence: probability,
                probabilities: {
                  [choice]: probability,
                  ...Object.fromEntries(
                    others.map((option) => [option, (1 - probability) / 2])
                  ),
                },
              },
            },
            usage: { input_tokens: 90, output_tokens: 0 },
          });
        },
      } as never,
    });
    const job = testJob(
      env,
      testDeps(env, backend.binding, (spec) => filesOp(env, spec))
    );
    const result = yield* Effect.promise(() => runStep(classifyCard(job)));
    if (result.mode !== "completed") {
      throw new Error("expected a completed classification");
    }
    const recorded = backend.callsTo(RECORD).map((call) => call.args);
    return { aiCalls, recorded, result };
  });

  it.live("an unquoted quotation becomes a quote", () =>
    Effect.gen(function* () {
      const { recorded, result } = yield* review(
        { content: "Make it work, then make it fast. — my old teacher" },
        { choice: "quote", probability: 0.92 }
      );
      expect(result).toMatchObject({ confidence: 0.92, type: "quote" });
      expect(recorded).toEqual([
        expect.objectContaining({ confidence: 0.92, type: "quote" }),
      ]);
    })
  );

  test.each([
    ["the quote-mark heuristic", '"Are you coming to dinner tonight?"', "text"],
    [
      "the palette rule for CSS",
      ".button { color: #ffffff; background: #000000; }",
      "text",
    ],
  ])("vetoes %s", (_name, content, choice) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { result } = yield* review(
          { content },
          { choice, probability: 0.9 }
        );
        expect(result.type).toBe("text");
      })
    )
  );

  it.live("AI paused keeps the rules and calls no model", () =>
    Effect.gen(function* () {
      const { aiCalls, result } = yield* review(
        { content: "Make it work. — someone" },
        { choice: "quote", gate: "paused", probability: 0.99 }
      );
      expect(result.type).toBe("text");
      expect(aiCalls).toEqual([]);
    })
  );
});
