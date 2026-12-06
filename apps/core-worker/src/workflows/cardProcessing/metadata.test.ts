import { beforeEach, describe, expect, test } from "bun:test";
import {
  AI_METADATA_PROMPT_VERSION,
  buildLinkMetadataPrompt,
  MAX_AI_METADATA_INPUT_CHARS,
  sha256Hex,
} from "@teak/files-protocol";
import type { FilesOp } from "../../opSpecs";
import {
  CARD_ID,
  createCardConvex,
  createFakeOps,
  createMemoryBucket,
  type FakeCard,
  makeCard,
  type OpAnswer,
  testDeps,
  testEnv,
  testJob,
  USER_ID,
} from "../../test/cardProcessingKit";
import { TEST_CONVEX_SITE_URL } from "../../test/fakeConvex";
import type { OpCaller } from "../deps";
import { callFilesOp } from "../filesOps";
import { createWorkflowTelemetry, type WorkflowTelemetry } from "../telemetry";
import {
  buildLinkContentParts,
  generateCardMetadata,
  type MetadataOptions,
} from "./metadata";
import { rawMetadataKey } from "./rawMetadata";

const WAVEFORM = {
  detail: Array.from({ length: 200 }, () => 50),
  grid: Array.from({ length: 45 }, () => 50),
};

const processedAudio = (text: string, durationSeconds = 3) => ({
  data: {
    facts: {
      container: "mp3",
      durationSeconds,
      hasAudio: true,
      hasVideo: false,
      height: null,
      videoCodec: null,
      width: null,
    },
    peaks: WAVEFORM,
    transcript: { status: "completed", text },
  },
});

let aiResult: { language?: string; summary: string; tags: string[] };
let aiError: "capacity" | "invalid" | null;
let aiPrompts: string[];
let dataPoints: AnalyticsEngineDataPoint[];

const workersAi = {
  run: (_model: string, input: { messages: Array<{ content: string }> }) => {
    aiPrompts.push(input.messages.at(-1)?.content ?? "");
    if (aiError === "capacity") {
      return Promise.reject(
        Object.assign(new Error("Capacity temporarily exceeded"), {
          code: 3040,
        })
      );
    }
    return Promise.resolve({
      response:
        aiError === "invalid" ? "not json at all" : JSON.stringify(aiResult),
      usage: { completion_tokens: 30, prompt_tokens: 120 },
    });
  },
};

const DEFER: MetadataOptions = {
  capacity: "defer",
  restorePendingOnDefer: false,
};

const setup = (
  fields: Partial<FakeCard> | null,
  answers: Partial<Record<FilesOp, OpAnswer>> = {},
  envFields: Partial<Parameters<typeof testEnv>[0]> = {},
  handlers: Parameters<typeof createCardConvex>[1] = {},
  network?: (url: string) => Response | undefined
) => {
  const card = fields ? makeCard({ content: "", ...fields }) : null;
  const siteRequests: string[] = [];
  const pinned = network
    ? {
        pinnedFetch: (url: string) => {
          siteRequests.push(url);
          return Promise.resolve(
            network(url) ?? new Response("{}", { status: 404 })
          );
        },
      }
    : {};
  const convex = createCardConvex(card, handlers);
  const fakes = createFakeOps(answers);
  const env = testEnv({
    AI: workersAi as never,
    AI_USAGE: {
      writeDataPoint: (point: AnalyticsEngineDataPoint) => {
        dataPoints.push(point);
      },
    },
    ...envFields,
  });
  const ops: OpCaller = (spec) =>
    spec.op === "generate-text-metadata" || spec.op === "generate-link-metadata"
      ? callFilesOp(env, spec)
      : fakes.ops(spec);
  const job = testJob(env, testDeps(env, convex.fetcher, ops, pinned));
  const generateWith = (
    telemetry: WorkflowTelemetry,
    cardType: string,
    options: MetadataOptions = DEFER
  ) => generateCardMetadata(job, telemetry, cardType, options);
  const generate = (cardType: string, options: MetadataOptions = DEFER) =>
    generateWith(createWorkflowTelemetry(env), cardType, options);
  const saved = () =>
    convex.callsTo("workflows/aiMetadata/mutations:updateCardAI").at(-1)?.args;
  return { card, convex, fakes, generate, generateWith, saved, siteRequests };
};

beforeEach(() => {
  aiResult = { summary: "summary", tags: ["tag1"] };
  aiError = null;
  aiPrompts = [];
  dataPoints = [];
});

describe("link content for the prompt", () => {
  test("uses every preview field", () => {
    const parts = buildLinkContentParts({
      metadata: {
        linkPreview: {
          author: "A",
          description: "D",
          publishedAt: "Date",
          publisher: "P",
          status: "success",
          title: "T",
        },
      },
    });
    expect(parts).toEqual([
      "Title: T",
      "Description: D",
      "Author: A",
      "Publisher: P",
      "Published: Date",
    ]);
  });

  test.each([
    ["no preview", { url: "https://example.com" }, "URL: https://example.com"],
    [
      "no URL",
      { content: "https://fallback.com" },
      "URL: https://fallback.com",
    ],
  ])(
    "falls back to the URL before a preview with %s",
    (_name, card, expected) => {
      expect(buildLinkContentParts(card)).toEqual([expected]);
    }
  );

  test("cuts the site's summary so the whole prompt fits the model", () => {
    const url = `https://en.wikipedia.org/wiki/${"x".repeat(500)}`;
    const parts = buildLinkContentParts(
      {
        metadata: {
          linkPreview: {
            description: "d".repeat(2000),
            status: "success",
            title: "T",
          },
        },
        url,
      },
      "s".repeat(9000)
    );
    const prompt = buildLinkMetadataPrompt(parts.join("\n"), url);

    expect(prompt).toHaveLength(MAX_AI_METADATA_INPUT_CHARS);
    expect(prompt).not.toContain("[Content truncated");
    expect(parts.at(-1)).toStartWith("Summary: sss");
    expect(prompt).toContain(parts.at(-1) ?? "missing");
    expect(prompt).toContain(`URL: ${url}`);
  });
});

describe("generating metadata", () => {
  test("a text card's tags are saved trimmed, lowercased and once each", async () => {
    aiResult = {
      summary: "Words",
      tags: ["word", " Word ", "WORD", "", "design", "design"],
    };
    const { generate, saved } = setup({ content: "word word" });

    const result = await generate("text");

    expect(result).toEqual({
      aiPromptVersion: AI_METADATA_PROMPT_VERSION,
      aiTagsCount: 2,
      cardType: "text",
      confidence: 0.95,
      hasSummary: true,
      hasTranscript: false,
      mode: "completed",
    });
    expect(saved()).toMatchObject({
      aiSummary: "Words",
      aiTags: ["word", "design"],
      processingStatus: { metadata: { status: "completed" } },
    });
  });

  test("a note's [[…]] links reach the model as their titles", async () => {
    const { generate } = setup({
      content:
        "See [[Garden plan|teak:k17a8m9x2p3q4r5s6t7u8v9w0y1z2a3b]] first, and `[[Raw|teak:k27a8m9x2p3q4r5s6t7u8v9w0y1z2a3b]]`",
    });
    await generate("text");
    expect(aiPrompts.at(-1)).toContain("See Garden plan first");
    expect(aiPrompts.at(-1)).not.toContain("teak:k17");
  });

  test("sends only its own stage, so a parallel renderables write survives", async () => {
    const { generate, saved } = setup({ content: "test" });
    await generate("text");
    expect(Object.keys(saved()?.processingStatus as object)).toEqual([
      "metadata",
    ]);
  });

  test("charges the call to the card's owner in AI usage", async () => {
    const { generate } = setup({ content: "hello" });
    await generate("text");
    expect(dataPoints).toHaveLength(1);
    expect(dataPoints[0]?.indexes).toEqual([USER_ID]);
    expect(dataPoints[0]?.blobs?.[0]).toBe(TEST_CONVEX_SITE_URL);
  });

  test("no AI output completes the stage without tags", async () => {
    aiResult = { summary: "", tags: [] };
    const { generate, saved } = setup({ content: "" });
    expect((await generate("text")).mode).toBe("skipped");
    expect(saved()).toMatchObject({
      aiTags: [],
      processingStatus: { metadata: { confidence: 0, status: "completed" } },
    });
  });

  describe("deferring to the backfill", () => {
    test("a deferral leaves a stage that already finished as it is", async () => {
      aiError = "invalid";
      const { card, generate } = setup({
        content: "content",
        processingStatus: {
          metadata: { completedAt: 5, status: "completed" },
        },
      });
      await generate("text", {
        capacity: "retry",
        restorePendingOnDefer: true,
      });
      expect(card?.processingStatus?.metadata).toEqual({
        completedAt: 5,
        status: "completed",
      });
    });

    test("an image source the op declines defers like a pending thumbnail", async () => {
      const { generate, saved } = setup(
        {
          fileKey: "f1",
          fileMetadata: { height: 1722, width: 3006 },
          thumbnailKey: "t1",
        },
        { "generate-image-metadata": { declined: "NOT_FOUND" } }
      );
      expect((await generate("image")).mode).toBe("deferred");
      expect(saved()).toBeUndefined();
    });
  });

  describe("images", () => {
    test.each([
      ["a raster image", { fileMetadata: { mimeType: "image/png" } }, "t1"],
    ])("%s is described from its thumbnail", async (_name, fields, key) => {
      const { fakes, generate, saved } = setup(
        { fileKey: "f1", thumbnailKey: "t1", ...fields },
        {
          "generate-image-metadata": {
            data: { summary: "A photo", tags: ["Photo", "photo", "sky"] },
          },
        }
      );
      const result = await generate("image");
      expect(result.confidence).toBe(0.9);
      expect(fakes.calls.at(-1)?.params.sourceKey).toBe(key);
      expect(saved()).toMatchObject({
        aiSummary: "A photo",
        aiTags: ["photo", "sky"],
      });
    });

    test("a known tiny image is never sent", async () => {
      const { fakes, generate } = setup({
        fileKey: "f1",
        fileMetadata: { height: 1, width: 1 },
        thumbnailKey: "t1",
      });
      expect((await generate("image")).mode).toBe("skipped");
      expect(fakes.calls).toEqual([]);
    });
  });

  describe("video", () => {
    const videoCard = {
      fileKey: "users/x/cards/c/file/clip.mp4",
      fileMetadata: { fileName: "clip.mp4", mimeType: "video/mp4" },
      thumbnailKey: "t1",
    };

    test("its thumbnail is described, titled with the file name", async () => {
      const { fakes, generate, saved } = setup(videoCard, {
        "generate-image-metadata": {
          data: { summary: "A talk", tags: ["talk"] },
        },
        "process-audio": processedAudio("welcome to the launch", 12),
      });
      const result = await generate("video");
      expect(result).toMatchObject({ confidence: 0.88, hasTranscript: true });
      expect(
        fakes.calls.find((call) => call.op === "generate-image-metadata")
          ?.params
      ).toEqual({ sourceKey: "t1", title: "clip.mp4", visualStyles: true });
      expect(saved()).toMatchObject({
        aiSummary: "A talk",
        aiTags: ["talk"],
        aiTranscript: "welcome to the launch",
      });
    });
  });

  describe("audio", () => {
    test("its transcript is stored and described; the step returns facts only", async () => {
      const transcript = "spoken text ".repeat(4000);
      aiResult = {
        language: "es",
        summary: "Una nota de voz.",
        tags: ["reunión"],
      };
      const { generate, saved } = setup(
        {
          fileKey: "users/x/cards/c/file/a.mp3",
          fileMetadata: { mimeType: "audio/mp3" },
        },
        { "process-audio": processedAudio(transcript) }
      );
      const result = await generate("audio");
      expect(saved()).toMatchObject({
        aiLanguage: "es",
        aiSummary: "Una nota de voz.",
        aiTags: ["reunión"],
        aiTranscript: transcript,
      });
      expect(result).toEqual({
        aiLanguage: "es",
        aiPromptVersion: AI_METADATA_PROMPT_VERSION,
        aiTagsCount: 1,
        cardType: "audio",
        confidence: 0.85,
        hasSummary: true,
        hasTranscript: true,
        mode: "completed",
      });
      expect(JSON.stringify(result).length).toBeLessThan(256);
    });

    test.each([
      ["punctuation only", ".", undefined],
      ["a Whisper closing phrase on a short clip", "Thank you.", 3],
    ])(
      "%s stores no transcript, summary or tags",
      async (_n, text, duration) => {
        const { generate, saved } = setup(
          {
            fileKey: "users/x/cards/c/file/tone.wav",
            fileMetadata: { duration, mimeType: "audio/wav" },
          },
          { "process-audio": processedAudio(text) }
        );
        expect(await generate("audio")).toMatchObject({
          aiTagsCount: 0,
          hasTranscript: false,
        });
        expect(aiPrompts).toEqual([]);
        expect(saved()).toMatchObject({ aiTags: [] });
        expect(saved()).not.toHaveProperty("aiTranscript");
      }
    );

    test("an audio key outside the deployment's namespace is refused", async () => {
      const { generate } = setup({
        fileKey: "elsewhere/a.wav",
        fileMetadata: { mimeType: "audio/wav" },
      });
      await expect(generate("audio")).rejects.toThrow(
        "invalid_storage_key_namespace"
      );
    });
  });

  describe("links", () => {
    test("a link is described from its preview with the link prompt", async () => {
      aiResult = { summary: "Web content", tags: ["website"] };
      const { generate, saved } = setup({
        metadata: {
          linkPreview: {
            description: "An example website",
            status: "success",
            title: "Example Site",
          },
        },
        url: "https://example.com",
      });
      expect((await generate("link")).confidence).toBe(0.9);
      expect(aiPrompts[0]).toContain("Title: Example Site");
      expect(aiPrompts[0]).toContain("URL: https://example.com");
      expect(saved()).toMatchObject({ aiTags: ["website"] });
    });

    test("a page that couldn't be reached gets no invented summary or tags", async () => {
      aiResult = {
        summary: "This page provides technical information about SETX.",
        tags: ["windows"],
      };
      const { generate, saved } = setup({
        metadata: { linkPreview: { status: "error" } },
        url: "https://example.com/imported/a",
      });
      expect((await generate("link")).mode).toBe("skipped");
      expect(aiPrompts).toEqual([]);
      expect(saved()).toMatchObject({ aiTags: [] });
      expect(saved()).not.toHaveProperty("aiSummary");
    });

    test("reads the site's summary that categorization kept", async () => {
      const { generate } = setup({
        metadata: {
          linkCategory: {
            category: "research",
            fetchedAt: 1,
            raw: {
              remote: {
                source: "arxiv",
                sourceUrl: "https://arxiv.org/abs/1706.03762",
                summary: "We propose X.",
              },
            },
            sourceUrl: "https://arxiv.org/abs/1706.03762",
          },
          linkPreview: { status: "success", title: "A paper" },
        },
        url: "https://arxiv.org/abs/1706.03762",
      });
      await generate("link");
      expect(aiPrompts[0]).toContain("Title: A paper");
      expect(aiPrompts[0]).toContain("Summary: We propose X.");
    });

    test("ignores a summary kept for the link's earlier URL", async () => {
      const { generate } = setup({
        metadata: {
          linkCategory: {
            category: "research",
            fetchedAt: 1,
            raw: {
              remote: {
                source: "arxiv",
                sourceUrl: "https://arxiv.org/abs/1706.03762",
                summary: "We propose X.",
              },
            },
            sourceUrl: "https://arxiv.org/abs/1706.03762",
          },
          linkPreview: { status: "success", title: "Another page" },
        },
        url: "https://example.com/another-page",
      });
      await generate("link");
      expect(aiPrompts[0]).toContain("Title: Another page");
      expect(aiPrompts[0]).not.toContain("Summary:");
    });

    test("reads an archived summary back from R2", async () => {
      const { bucket } = createMemoryBucket();
      const raw = JSON.stringify({
        remote: {
          source: "wikipedia",
          sourceUrl: "https://en.wikipedia.org/wiki/Leaf",
          summary: "Leaves make sugar.",
        },
      });
      const digest = await sha256Hex(raw);
      const card = makeCard({});
      const key = rawMetadataKey(
        "",
        { _id: card._id, userId: card.userId },
        "linkCategory",
        digest
      );
      await bucket.put(key, raw);
      const { generate } = setup(
        {
          metadata: {
            linkCategory: {
              category: "article",
              fetchedAt: 1,
              rawSha256: digest,
              rawStorageKey: key,
              sourceUrl: "https://en.wikipedia.org/wiki/Leaf",
            },
            linkPreview: { status: "success", title: "Leaf" },
          },
          url: "https://en.wikipedia.org/wiki/Leaf",
        },
        {},
        { BUCKET: bucket }
      );
      await generate("link");
      expect(aiPrompts[0]).toContain("Summary: Leaves make sugar.");
    });
  });

  describe("documents", () => {
    const pdfCard = {
      fileKey: "users/x/cards/c/file/report.pdf",
      fileMetadata: { fileName: "report.pdf", mimeType: "application/pdf" },
    };

    test("a PDF's text is stored in R2 and its searchable prefix in Convex", async () => {
      const memory = createMemoryBucket();
      const { convex, generate } = setup(
        pdfCard,
        {
          inspect: {
            data: {
              facts: { characterCount: 40, pageCount: 1 },
              text: "Kestrel Freight agreed to net 30 days.",
            },
          },
        },
        { BUCKET: memory.bucket }
      );
      expect((await generate("document")).mode).toBe("completed");
      const [key] = [...memory.objects.keys()];
      expect(key).toMatch(
        new RegExp(`/${CARD_ID}/document-text/[a-f0-9]{64}\\.txt$`)
      );
      expect(memory.objects.get(key as string)).toBe(
        "Kestrel Freight agreed to net 30 days."
      );
      expect(
        convex.callsTo("storage/ownership:registerObject")[0]?.args
      ).toEqual({ key, userId: USER_ID });
      expect(
        convex.callsTo("card/documentText:saveDocumentText")[0]?.args
      ).toMatchObject({
        charCount: 38,
        key,
        text: "Kestrel Freight agreed to net 30 days.",
        truncated: false,
      });
      expect(aiPrompts[0]).toContain("report.pdf");
      expect(aiPrompts[0]).toContain("Kestrel Freight");
    });

    test("a scan's first pages are read for search, the summary and tags, and never stored as its text", async () => {
      const memory = createMemoryBucket();
      const { convex, fakes, generate, saved } = setup(
        pdfCard,
        {
          inspect: { data: { facts: { pageCount: 12 }, text: "" } },
          "ocr-pdf-pages": {
            data: {
              pageCount: 12,
              pagesRead: 3,
              text: "LEASE AGREEMENT\n\nTenant: Dana Reyes",
            },
          },
        },
        { BUCKET: memory.bucket }
      );
      expect((await generate("document")).mode).toBe("completed");
      expect(fakes.calls.find((call) => call.op === "ocr-pdf-pages")).toEqual({
        op: "ocr-pdf-pages",
        params: { sourceKey: pdfCard.fileKey },
      });
      expect(saved()).toMatchObject({
        aiOcrText: "LEASE AGREEMENT\n\nTenant: Dana Reyes",
        ocrCheckedAt: expect.any(Number),
      });
      expect(aiPrompts[0]).toContain("Tenant: Dana Reyes");
      expect(memory.objects.size).toBe(0);
      expect(convex.callsTo("card/documentText:saveDocumentText")).toEqual([]);
    });

    test("on the step's last attempt, a scan that can't be read now is described without it and left unread", async () => {
      aiResult = { summary: "A lease", tags: ["lease"] };
      const { generate, saved } = setup(pdfCard, {
        inspect: { data: { facts: { pageCount: 2 }, text: "" } },
        "ocr-pdf-pages": {
          throws: new Error("files_worker_error:RENDERER_UNAVAILABLE:503:r1"),
        },
      });
      expect(
        (await generate("document", { ...DEFER, lastAttempt: true })).mode
      ).toBe("completed");
      expect(saved()).toMatchObject({ aiTags: ["lease"] });
      expect(saved()?.ocrCheckedAt).toBeUndefined();
      expect(saved()?.aiOcrText).toBeUndefined();
    });
  });

  describe("quotes and palettes", () => {
    test.each(["text", "quote"])(
      "an empty %s card gets no made-up summary or tags",
      async (cardType) => {
        const { generate, saved } = setup({ content: "  \n " });
        expect((await generate(cardType)).mode).toBe("skipped");
        expect(aiPrompts).toEqual([]);
        expect(saved()).toMatchObject({ aiTags: [] });
        expect(saved()?.aiSummary).toBeUndefined();
      }
    );

    test("a palette's named colors lead its prompt", async () => {
      const { generate } = setup({
        colors: [{ hex: "#ff0000", name: "Red" }, { hex: "#00ff00" }],
        content: "My palette",
      });
      expect((await generate("palette")).confidence).toBe(0.9);
      expect(aiPrompts[0]).toContain(
        "Colors: #ff0000 (Red), #00ff00\nMy palette"
      );
    });
  });
});
