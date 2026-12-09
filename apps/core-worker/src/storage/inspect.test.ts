import { describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { FakeBucket } from "../test/testsupport";
import { inspectZipRanged, runInspect } from "./inspect";

describe("zip inspection over ranged reads", () => {
  const buildWordArchive = (): Uint8Array =>
    zipSync({
      "[Content_Types].xml": new TextEncoder().encode("<Types/>"),
      "word/document.xml": new TextEncoder().encode(
        "<w:body><w:p><w:t>Hello</w:t></w:p><w:p><w:t>World</w:t></w:p></w:body>"
      ),
    });

  test("counts entries and extracts docx body text", async () => {
    const bucket = new FakeBucket();
    bucket.objects.set("doc.zip", { bytes: buildWordArchive() });

    const inspection = await inspectZipRanged(bucket, "doc.zip", "word");
    expect(inspection.facts.archiveFileCount).toBe(2);
    expect(inspection.facts.archiveDirectoryCount).toBe(0);
    expect(inspection.facts.inspectedEntryCount).toBe(2);
    expect(inspection.facts.slideCount).toBeUndefined();
    expect(inspection.text).toBe("Hello World");
  });

  test("keeps a word whole when Word splits it across runs", async () => {
    const bucket = new FakeBucket();
    bucket.objects.set("split.docx", {
      bytes: zipSync({
        "word/document.xml": new TextEncoder().encode(
          '<w:body><w:p><w:r><w:t xml:space="preserve">Teak is a know</w:t></w:r><w:proofErr w:type="spellStart"/><w:r><w:rPr><w:b/></w:rPr><w:t>ledge</w:t></w:r><w:r><w:t xml:space="preserve"> hub</w:t></w:r></w:p><w:p><w:r><w:t>Line</w:t><w:br/><w:t>break</w:t></w:r></w:p></w:body>'
        ),
      }),
    });

    const inspection = await inspectZipRanged(bucket, "split.docx", "word");
    expect(inspection.text).toBe("Teak is a knowledge hub Line break");
    expect(inspection.facts.wordCount).toBe(7);
  });
  test("reads only a bounded number of bytes for large archives", async () => {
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

    const inspection = await inspectZipRanged(bucket, "big.bin", "zip");
    expect(inspection.facts.archiveFileCount).toBe(1);
    expect(bytesRead).toBeLessThan(1024 * 1024);
  });

  test("throws archive_parse_failed for non-archive bytes", async () => {
    const bucket = new FakeBucket();
    bucket.objects.set("junk.bin", { bytes: new Uint8Array([1, 2, 3]) });
    await expect(inspectZipRanged(bucket, "junk.bin", "zip")).rejects.toThrow(
      "archive_parse_failed"
    );
  });
});

describe("runInspect dispatch", () => {
  const bucket = new FakeBucket();

  test("text mode decodes bounded text with optional rtf stripping", async () => {
    bucket.objects.set("notes.md", {
      bytes: new TextEncoder().encode("# Notes\n\nhello"),
    });
    expect(
      (
        await runInspect(bucket, "notes.md", {
          maxBytes: 1024,
          mode: "text",
          rtf: false,
        })
      ).text
    ).toBe("# Notes\n\nhello");

    bucket.objects.set("notes.rtf", {
      bytes: new TextEncoder().encode(
        "{\\rtf1\\ansi{\\fonttbl}\\fs28 RTF  text, line}"
      ),
    });
    expect(
      (
        await runInspect(bucket, "notes.rtf", {
          maxBytes: 1024,
          mode: "text",
          rtf: true,
        })
      ).text
    ).toBe("RTF text, line");
  });
});
