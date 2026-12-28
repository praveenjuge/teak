import { FILES_UPLOAD_MAX_BYTES } from "@teak/shared/files/storage";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  extractDocumentFileText,
  FILES_INSPECT_MAX_ARCHIVE_BYTES,
  type FilesInspectParams,
  type FilesInspectResult,
  linkOcrSourceKeys,
} from "./inspect";
import type { FilesOpOutcome } from "./outcome";

const recordingInspect = (outcome: FilesOpOutcome<FilesInspectResult>) => {
  const calls: FilesInspectParams[] = [];
  return {
    calls,
    inspect: (params: FilesInspectParams) => {
      calls.push(params);
      return Effect.succeed(outcome);
    },
  };
};

describe("extractDocumentFileText", () => {
  for (const id of ["word", "powerpoint", "excel", "excel-legacy", "numbers"]) {
    it.live(`converts the text of a file in the ${id} format`, () =>
      Effect.gen(function* () {
        const { calls, inspect } = recordingInspect({
          kind: "ok",
          data: { text: "Minutes" },
        });
        const result = yield* extractDocumentFileText(
          inspect,
          "k",
          { id, kind: "office" },
          {}
        );
        expect(result).toEqual({ text: "Minutes" });
        expect(calls[0]).toMatchObject({
          formatId: id,
          maxBytes: FILES_INSPECT_MAX_ARCHIVE_BYTES,
          mode: "office",
        });
      })
    );
  }

  it.live("reads a PDF's text and page count up to the upload size", () =>
    Effect.gen(function* () {
      const { calls, inspect } = recordingInspect({
        kind: "ok",
        data: { facts: { pageCount: 3 }, text: "Paper" },
      });
      const result = yield* extractDocumentFileText(
        inspect,
        "k",
        { id: "pdf", kind: "pdf" },
        {}
      );
      expect(result).toEqual({ pageCount: 3, text: "Paper" });
      expect(calls[0]).toMatchObject({
        maxBytes: FILES_UPLOAD_MAX_BYTES,
        mode: "pdf",
      });
    })
  );

  it.live("asks nothing for a format without text", () =>
    Effect.gen(function* () {
      const { calls, inspect } = recordingInspect({
        code: "UNSUPPORTED",
        kind: "declined",
        message: "UNSUPPORTED",
      });
      const result = yield* extractDocumentFileText(
        inspect,
        "k",
        { id: "png", kind: "image" },
        {}
      );
      expect(result).toEqual({ text: "" });
      expect(calls).toEqual([]);
    })
  );

  it.live("reads a declined document as no text", () =>
    Effect.gen(function* () {
      const { inspect } = recordingInspect({
        code: "UNSUPPORTED",
        kind: "declined",
        message: "UNSUPPORTED",
      });
      expect(
        yield* extractDocumentFileText(
          inspect,
          "k",
          { id: "markdown", kind: "markdown" },
          {}
        )
      ).toEqual({ text: "" });
    })
  );
});

describe("linkOcrSourceKeys", () => {
  it("reads the preview image, then the screenshot", () => {
    expect(
      linkOcrSourceKeys({
        imageStorageKey: "og",
        screenshotStorageKey: "shot",
      })
    ).toEqual(["og", "shot"]);
  });

  it("reads only the images a preview has", () => {
    expect(linkOcrSourceKeys({ screenshotStorageKey: "shot" })).toEqual([
      "shot",
    ]);
    expect(linkOcrSourceKeys(undefined)).toEqual([]);
  });
});
