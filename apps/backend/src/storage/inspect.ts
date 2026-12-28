import { FILES_PDF_TEXT_MAX_PAGES } from "@teak/shared/files/limits";
import { Effect } from "effect";
import { OpFailure } from "../ops/opFailure";
import { FILES_EXTRACTED_TEXT_MAX_BYTES } from "../protocol";
import { FilesBucket, R2ReadFailed } from "../services";
import { type OfficeTextEnv, officeText } from "./officeText";
import { type ZipError, zipDirectory, zipRange } from "./zip";

export const MAX_PDF_TEXT_PAGES = FILES_PDF_TEXT_MAX_PAGES;
export const MAX_ARCHIVE_ENTRIES = 10_000;
const PPTX_SLIDE_REGEX = /^ppt\/slides\/slide\d+\.xml$/iu;
const CSS_COLOR_VARIABLE_REGEX =
  /--[a-z0-9_-]+\s*:\s*(?:#[0-9a-f]{3,8}\b|(?:rgb|hsl|oklab|oklch|lab|lch|color)\([^;]+\))/giu;

export type InspectRequest =
  | { formatId: string; maxBytes: number; mode: "office" }
  | { formatId: string; maxBytes: number; mode: "zip" }
  | { maxBytes: number; mode: "css" }
  | { maxBytes: number; mode: "text"; rtf: boolean };

export interface InspectResult {
  facts?: Record<string, number>;
  text?: string;
}

const countWords = (text: string): number =>
  Array.from(text.matchAll(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)).length;

export const textFacts = (text: string): Record<string, number> => ({
  characterCount: text.length,
  headingCount: Array.from(text.matchAll(/^\s{0,3}#{1,6}\s+/gmu)).length,
  lineCount: text.length === 0 ? 0 : text.split(/\r?\n/u).length,
  wordCount: countWords(text),
});

export const extractRtfText = (value: string): string =>
  value
    .replace(/\\'[0-9a-f]{2}/giu, " ")
    .replace(/\\[a-z]+-?\d* ?/giu, " ")
    .replace(/[{}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

const boundedRead = (
  bucket: R2Bucket,
  key: string,
  maxBytes: number
): Effect.Effect<Uint8Array | null, OpFailure | R2ReadFailed> =>
  Effect.gen(function* () {
    const object = yield* FilesBucket.use((files) => files.get(key)).pipe(
      Effect.provide(FilesBucket.layer(bucket))
    );
    if (!object) {
      return null;
    }
    if ((object.size ?? 0) <= maxBytes) {
      return new Uint8Array(
        yield* Effect.tryPromise({
          try: () => object.arrayBuffer(),
          catch: (cause) => new R2ReadFailed({ cause, key }),
        })
      );
    }
    yield* Effect.promise(() => object.body.cancel().catch(() => undefined));
    return yield* zipRange(bucket, key, 0, maxBytes);
  });

/** How many files, folders and slides an archive holds, from its directory. */
export const zipFacts = Effect.fn("zipFacts")(function* (
  bucket: R2Bucket,
  key: string,
  formatId: string
): Effect.fn.Return<Record<string, number>, ZipError> {
  const { entries } = yield* zipDirectory(bucket, key);
  let archiveDirectoryCount = 0;
  let archiveFileCount = 0;
  let slideCount = 0;
  let compressedBytes = 0;
  let uncompressedBytes = 0;
  for (const entry of entries.slice(0, MAX_ARCHIVE_ENTRIES)) {
    compressedBytes += entry.compressedSize;
    uncompressedBytes += entry.uncompressedSize;
    if (entry.name.endsWith("/")) {
      archiveDirectoryCount += 1;
    } else {
      archiveFileCount += 1;
    }
    if (PPTX_SLIDE_REGEX.test(entry.name)) {
      slideCount += 1;
    }
  }
  return {
    archiveDirectoryCount,
    archiveFileCount,
    compressedBytes,
    inspectedEntryCount: entries.length,
    ...(formatId === "powerpoint" ? { slideCount } : {}),
    uncompressedBytes,
  };
});

export type InspectError = OpFailure | R2ReadFailed;

export const inspection = (
  env: OfficeTextEnv,
  key: string,
  request: InspectRequest
): Effect.Effect<InspectResult, InspectError> =>
  Effect.gen(function* () {
    if (request.mode === "office") {
      return {
        text: yield* officeText(env, key, request.formatId, request.maxBytes),
      };
    }
    if (request.mode === "zip") {
      const facts = yield* zipFacts(env.BUCKET, key, request.formatId);
      // A count is worth no retry, so a failed conversion only leaves it out.
      const text = yield* officeText(
        env,
        key,
        request.formatId,
        request.maxBytes
      ).pipe(Effect.orElseSucceed(() => ""));
      return {
        facts: { ...facts, ...(text && { wordCount: countWords(text) }) },
      };
    }
    const bytes = yield* boundedRead(env.BUCKET, key, request.maxBytes);
    if (!bytes) {
      return yield* new OpFailure("source_not_found");
    }
    if (request.mode === "css") {
      const text = new TextDecoder().decode(bytes);
      return {
        facts: {
          colorVariableCount: Array.from(
            text.matchAll(CSS_COLOR_VARIABLE_REGEX)
          ).length,
          ...textFacts(text),
        },
      };
    }
    const decoded = new TextDecoder().decode(
      bytes.slice(0, FILES_EXTRACTED_TEXT_MAX_BYTES)
    );
    const text = request.rtf ? extractRtfText(decoded).trim() : decoded.trim();
    return { facts: textFacts(text), text };
  });
