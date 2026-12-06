import { describe, expect, test } from "bun:test";
import {
  createCardConvex,
  createFakeOps,
  type FakeCard,
  makeCard,
  testDeps,
  testEnv,
  testJob,
  USER_ID,
} from "../../test/cardProcessingKit";
import { TEST_CONVEX_SITE_URL } from "../../test/fakeConvex";
import { callFilesOp } from "../filesOps";
import { classifyCard } from "./classification";
import type { CardJob } from "./context";

const NO_DECISION = {
  decision: null,
  model: "@cf/cloudflare/clef-flash",
  version: 1,
};

const RECORD = "workflows/steps/classificationMutations:recordClassification";

const classify = async (fields: Record<string, unknown> | null) => {
  const card = fields
    ? ({ _id: "c1", userId: USER_ID, ...fields } as unknown as FakeCard)
    : null;
  const convex = createCardConvex(card);
  const env = testEnv();
  const job: CardJob = {
    cardId: (card?._id ?? "c1") as CardJob["cardId"],
    deps: testDeps(
      env,
      convex.fetcher,
      createFakeOps({ "decide-card-type": { data: NO_DECISION } }).ops
    ),
    env,
    origin: { convexSiteUrl: TEST_CONVEX_SITE_URL },
    rev: 0,
  };
  const result = await classifyCard(job);
  const recorded = convex.callsTo(RECORD).map((call) => call.args);
  const writes = convex.calls
    .filter((call) => call.kind === "mutation")
    .map((call) => call.args);
  return { recorded, result, writes };
};

const typeOf = async (fields: Record<string, unknown>) => {
  const { result } = await classify(fields);
  if (result.mode !== "completed") {
    throw new Error(`expected a completed classification, got ${result.mode}`);
  }
  return result.type;
};

describe("classification step", () => {
  test("skips a card deleted before classification", async () => {
    const { recorded, result } = await classify(null);
    expect(result).toEqual({ mode: "skipped" });
    expect(recorded).toEqual([]);
  });

  test("a saved quote stays a quote, recording only its confidence", async () => {
    const { recorded, result } = await classify({
      content: "to be or not to be",
      processingStatus: { classify: { status: "pending" } },
      type: "quote",
    });
    expect(result).toMatchObject({ confidence: 0.95, type: "quote" });
    expect(recorded).toEqual([{ cardId: "c1", confidence: 0.95 }]);
  });

  test("a quote with a URL is re-classified as a link", async () => {
    const { recorded } = await classify({
      type: "quote",
      url: "https://example.com",
    });
    expect(recorded).toEqual([{ cardId: "c1", confidence: 0.9, type: "link" }]);
  });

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
  ])("%s is classified as %s", async (_name, fields, expected) => {
    expect(await typeOf(fields)).toBe(expected);
  });

  test.each([
    "https://www.example.com/report.pdf",
    "https://example.com/report.pdf?utm_source=newsletter",
  ])(
    "a link saved as %p, a form of its PDF URL, stays a link",
    async (content) => {
      // Convex saved it as a bare link (isBareLinkContent), so classification
      // must not turn it into a document.
      expect(
        await typeOf({
          content,
          type: "link",
          url: "https://example.com/report.pdf",
        })
      ).toBe("link");
    }
  );

  describe("palettes", () => {
    test("a list of hex colors is a palette with the rules' confidence", async () => {
      const { result } = await classify({ content: "#ff0000 #00ff00 #0000ff" });
      expect(result).toMatchObject({ confidence: 0.88, type: "palette" });
    });

    test.each([
      "#2050D0",
      "red green blue",
      "rgb(255, 87, 51)",
      "--bg-primary: #FF5733",
      "Use #0F4C81 for headings and #FF5500 for buttons",
      "#ff00aa, #00ffaa, rgb(0, 10, 20)",
    ])("%p is a palette", async (content) => {
      expect(await typeOf({ content })).toBe("palette");
    });

    test.each([
      "My brand colors palette",
      "Bathroom ideas: dark green tiles, oak shelves, brass taps.",
      "Follow up on issue #123 before Friday",
      "#123, #456",
      "Use rgb(255, 87, 51) for buttons",
    ])("prose %p stays text", async (content) => {
      expect(await typeOf({ content, type: "text" })).toBe("text");
    });

    test("multi-word colour names are stored as the colours they name", async () => {
      const { writes } = await classify({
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
    });

    test("a long comma-separated note is classified without stalling", async () => {
      const startedAt = performance.now();
      expect(
        await typeOf({ content: "a,".repeat(100_000), type: "text" })
      ).toBe("text");
      expect(performance.now() - startedAt).toBeLessThan(1000);
    });
  });
});

describe("card type review by Clef", () => {
  const review = async (
    fields: { content: string; type?: string; url?: string },
    options: {
      choice?: string | Error;
      gate?: string;
      probability?: number;
    } = {}
  ) => {
    const card = makeCard({ ...fields, type: fields.type ?? "text" });
    const convex = createCardConvex(card);
    const aiCalls: Record<string, unknown>[] = [];
    const points: AnalyticsEngineDataPoint[] = [];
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
      AI_USAGE: {
        writeDataPoint: (point: AnalyticsEngineDataPoint) => {
          points.push(point);
        },
      } as AnalyticsEngineDataset,
    });
    const job = testJob(
      env,
      testDeps(env, convex.fetcher, (spec) => callFilesOp(env, spec))
    );
    const result = await classifyCard(job);
    if (result.mode !== "completed") {
      throw new Error("expected a completed classification");
    }
    const recorded = convex.callsTo(RECORD).map((call) => call.args);
    return { aiCalls, points, recorded, result };
  };

  test("an unquoted quotation becomes a quote, charged to the owner", async () => {
    const { points, recorded, result } = await review(
      { content: "Make it work, then make it fast. — my old teacher" },
      { choice: "quote", probability: 0.92 }
    );
    expect(result).toMatchObject({ confidence: 0.92, type: "quote" });
    expect(recorded).toEqual([
      expect.objectContaining({ confidence: 0.92, type: "quote" }),
    ]);
    expect(points.map((point) => point.indexes)).toEqual([[USER_ID]]);
    expect(points[0]?.blobs?.slice(1, 3)).toEqual([
      "@cf/cloudflare/clef-flash",
      "teak.ai.decision",
    ]);
    expect(points[0]?.doubles?.[2]).toBe(90);
  });

  test.each([
    ["the quote-mark heuristic", '"Are you coming to dinner tonight?"', "text"],
    [
      "the palette rule for CSS",
      ".button { color: #ffffff; background: #000000; }",
      "text",
    ],
  ])("vetoes %s", async (_name, content, choice) => {
    const { result } = await review({ content }, { choice, probability: 0.9 });
    expect(result.type).toBe("text");
  });

  test("AI paused keeps the rules and calls no model", async () => {
    const { aiCalls, result } = await review(
      { content: "Make it work. — someone" },
      { choice: "quote", gate: "paused", probability: 0.99 }
    );
    expect(result.type).toBe("text");
    expect(aiCalls).toEqual([]);
  });
});
