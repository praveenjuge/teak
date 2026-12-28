import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { zipSync } from "fflate";
import type { WorkersAiBinding } from "../ai/aiGateway";
import { failureText } from "../test/effects";
import { FakeBucket } from "../test/testsupport";
import { inspection, zipFacts } from "./inspect";

const converting = (data: string, seen: string[] = []): WorkersAiBinding => ({
  run: () => Promise.reject(new Error("no model runs")),
  toMarkdown: ({ blob, name }) => {
    // The real service refuses a file without a type.
    if (!blob.type) {
      return Promise.reject(new Error("invalid file"));
    }
    seen.push(name);
    return Promise.resolve({
      data,
      format: "text",
      id: "1",
      mimeType: "",
      name,
      tokens: 0,
    });
  },
});

const docx = zipSync({
  "[Content_Types].xml": new TextEncoder().encode("<Types/>"),
  "ppt/slides/slide1.xml": new TextEncoder().encode("<p:sld/>"),
});

describe("office files", () => {
  const inspectOffice = (
    AI: WorkersAiBinding | undefined,
    mode: "office" | "zip" = "office",
    maxBytes = 1024 * 1024
  ) => {
    const BUCKET = new FakeBucket();
    BUCKET.objects.set("deck", { bytes: docx });
    return inspection({ AI, BUCKET }, "deck", {
      formatId: "powerpoint",
      maxBytes,
      mode,
    });
  };

  it.live("takes the text from Workers AI, without its made-up names", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const text =
        "Slide number: 1\n\nHello\n\n_EMPTY\tBudget\tEMPTY1\nJan\t2\nEMPTY seats";
      expect(yield* inspectOffice(converting(text, seen))).toEqual({
        text: "Hello\n\n\tBudget\nJan\t2\nEMPTY seats",
      });
      expect(seen).toEqual(["file.pptx"]);
    })
  );

  it.live("counts slides and words for the card's facts", () =>
    Effect.gen(function* () {
      const { facts } = yield* inspectOffice(converting("Two words"), "zip");
      expect(facts).toMatchObject({
        archiveFileCount: 2,
        slideCount: 1,
        wordCount: 2,
      });
    })
  );

  it.live("has no text for a file that is too big or can't be read", () =>
    Effect.gen(function* () {
      const refusing = (toMarkdown: WorkersAiBinding["toMarkdown"]) => ({
        ...converting(""),
        toMarkdown,
      });
      const unreadable = refusing(() =>
        Promise.resolve({
          error: "Invalid Word Document",
          format: "error",
          id: "1",
          mimeType: "",
          name: "",
        })
      );
      const failing = refusing(() =>
        Promise.reject(new SyntaxError("Unexpected token 'E'"))
      );
      expect(yield* inspectOffice(undefined)).toEqual({ text: "" });
      expect(yield* inspectOffice(unreadable)).toEqual({ text: "" });
      expect(yield* inspectOffice(failing)).toEqual({ text: "" });
      expect(yield* inspectOffice(converting("x"), "office", 10)).toEqual({
        text: "",
      });
    })
  );

  it.live("fails while Workers AI is busy, but still counts the slides", () =>
    Effect.gen(function* () {
      const busy = {
        ...converting(""),
        toMarkdown: () => Promise.reject(new Error("429 too many requests")),
      };
      expect(yield* failureText(inspectOffice(busy))).toContain(
        "workers_ai_capacity_exhausted"
      );
      expect((yield* inspectOffice(busy, "zip")).facts?.slideCount).toBe(1);
    })
  );
});

describe("zip facts over ranged reads", () => {
  it.live("reads only a bounded number of bytes for large archives", () =>
    Effect.gen(function* () {
      const bigEntry = new TextEncoder().encode("x".repeat(4 * 1024 * 1024));
      const bytes = zipSync({ "data.bin": bigEntry });
      const bucket = new FakeBucket();
      let bytesRead = 0;
      const wrappedGet = bucket.get.bind(bucket);
      (bucket as unknown as { get: typeof bucket.get }).get = (
        key: string,
        options?: { range?: { offset?: number; length?: number } }
      ): ReturnType<typeof wrappedGet> => {
        bytesRead += options?.range?.length ?? bytes.length;
        return wrappedGet(key, options);
      };
      bucket.objects.set("big.bin", { bytes });

      const facts = yield* zipFacts(bucket, "big.bin", "zip");
      expect(facts.archiveFileCount).toBe(1);
      expect(bytesRead).toBeLessThan(1024 * 1024);
    })
  );

  it.live("throws archive_parse_failed for non-archive bytes", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      bucket.objects.set("junk.bin", { bytes: new Uint8Array([1, 2, 3]) });
      expect(yield* failureText(zipFacts(bucket, "junk.bin", "zip"))).toContain(
        "archive_parse_failed"
      );
    })
  );
});

describe("runInspect dispatch", () => {
  const bucket = new FakeBucket();

  it.live("text mode decodes bounded text with optional rtf stripping", () =>
    Effect.gen(function* () {
      bucket.objects.set("notes.md", {
        bytes: new TextEncoder().encode("# Notes\n\nhello"),
      });
      expect(
        (yield* inspection({ BUCKET: bucket }, "notes.md", {
          maxBytes: 1024,
          mode: "text",
          rtf: false,
        })).text
      ).toBe("# Notes\n\nhello");

      bucket.objects.set("notes.rtf", {
        bytes: new TextEncoder().encode(
          "{\\rtf1\\ansi{\\fonttbl}\\fs28 RTF  text, line}"
        ),
      });
      expect(
        (yield* inspection({ BUCKET: bucket }, "notes.rtf", {
          maxBytes: 1024,
          mode: "text",
          rtf: true,
        })).text
      ).toBe("RTF text, line");
    })
  );
});
