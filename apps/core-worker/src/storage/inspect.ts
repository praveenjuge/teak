import { FILES_PDF_TEXT_MAX_PAGES } from "@teak/shared/files/limits";
import { Effect } from "effect";
import { OpFailure, runOpEffect } from "../opFailure";
import { FILES_EXTRACTED_TEXT_MAX_BYTES } from "../protocol";
import { FilesBucket, R2ReadFailed } from "../services";
import { type ZipError, zipDirectory, zipEntry, zipRange } from "./zip";

export {
  extractZipEntries,
  findEocd,
  parseCentralDirectory,
  rangeRead,
} from "./zip";

export const MAX_PDF_TEXT_PAGES = FILES_PDF_TEXT_MAX_PAGES;
export const MAX_ARCHIVE_ENTRIES = 10_000;
const MAX_ARCHIVE_ENTRY_BYTES = 512 * 1024;
const PPTX_SLIDE_REGEX = /^ppt\/slides\/slide\d+\.xml$/iu;
const DOCX_TEXT_PATH = "word/document.xml";
const XML_ENTITY_REGEX = /&(amp|apos|gt|lt|quot|#39);/gu;
const XML_ENTITIES: Record<string, string> = {
  "&#39;": "'",
  "&amp;": "&",
  "&apos;": "'",
  "&gt;": ">",
  "&lt;": "<",
  "&quot;": '"',
};
const CSS_COLOR_VARIABLE_REGEX =
  /--[a-z0-9_-]+\s*:\s*(?:#[0-9a-f]{3,8}\b|(?:rgb|hsl|oklab|oklch|lab|lch|color)\([^;]+\))/giu;

export type InspectRequest =
  | { formatId: string; mode: "zip" }
  | { maxBytes: number; mode: "css" }
  | { maxBytes: number; mode: "text"; rtf: boolean };

export interface InspectResult {
  facts?: Record<string, number>;
  text?: string;
}

export const textFacts = (text: string): Record<string, number> => ({
  characterCount: text.length,
  headingCount: Array.from(text.matchAll(/^\s{0,3}#{1,6}\s+/gmu)).length,
  lineCount: text.length === 0 ? 0 : text.split(/\r?\n/u).length,
  wordCount: Array.from(text.matchAll(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu))
    .length,
});

// Word and PowerPoint split one word across runs (a spell-check mark, a bold
// letter), so only paragraph ends and breaks separate text.
const decodeXmlText = (value: string): string =>
  value
    .replace(/<\/[wa]:p>|<[wa]:(?:br|cr|tab)\b[^>]*>/gu, " ")
    .replace(/<[^>]+>/gu, "")
    .replace(XML_ENTITY_REGEX, (entity) => XML_ENTITIES[entity] ?? entity)
    .replace(/\s+/gu, " ")
    .trim();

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

export interface ZipInspection {
  facts: {
    archiveDirectoryCount: number;
    archiveFileCount: number;
    compressedBytes: number;
    inspectedEntryCount: number;
    slideCount?: number;
    uncompressedBytes: number;
    wordCount?: number;
  };
  text: string;
}

/** Facts (and Word or PowerPoint text) of a stored zip-based file. */
export const zipInspection = Effect.fn("zipInspection")(function* (
  bucket: R2Bucket,
  key: string,
  formatId: string
): Effect.fn.Return<ZipInspection, ZipError> {
  const directory = yield* zipDirectory(bucket, key);
  const entries = directory.entries;

  let archiveDirectoryCount = 0;
  let archiveFileCount = 0;
  let slideCount = 0;
  let compressedBytes = 0;
  let uncompressedBytes = 0;
  let textBytes = 0;
  const textParts: string[] = [];
  const decoder = new TextDecoder();

  for (const entry of entries.slice(0, MAX_ARCHIVE_ENTRIES)) {
    compressedBytes += entry.compressedSize;
    uncompressedBytes += entry.uncompressedSize;
    if (entry.name.endsWith("/")) {
      archiveDirectoryCount += 1;
    } else {
      archiveFileCount += 1;
    }

    if (formatId === "powerpoint" && PPTX_SLIDE_REGEX.test(entry.name)) {
      slideCount += 1;
    }

    const shouldReadText =
      formatId === "word"
        ? entry.name === DOCX_TEXT_PATH
        : formatId === "powerpoint" && PPTX_SLIDE_REGEX.test(entry.name);

    if (
      !shouldReadText ||
      textBytes >= FILES_EXTRACTED_TEXT_MAX_BYTES ||
      entry.uncompressedSize > MAX_ARCHIVE_ENTRY_BYTES
    ) {
      continue;
    }

    // An entry that can't be read adds no text; the rest still count.
    const entryBytes = yield* zipEntry(
      bucket,
      key,
      directory,
      entry,
      MAX_ARCHIVE_ENTRY_BYTES
    ).pipe(Effect.catch(() => Effect.succeed(null)));
    if (!entryBytes) {
      continue;
    }
    textBytes += entryBytes.byteLength;
    if (textBytes <= FILES_EXTRACTED_TEXT_MAX_BYTES) {
      const decoded = decodeXmlText(decoder.decode(entryBytes));
      if (decoded) {
        textParts.push(decoded);
      }
    }
  }

  const text = textParts.join("\n").trim();
  return {
    facts: {
      archiveDirectoryCount,
      archiveFileCount,
      compressedBytes,
      inspectedEntryCount: entries.length,
      ...(formatId === "powerpoint" ? { slideCount } : {}),
      ...(text ? { wordCount: textFacts(text).wordCount } : {}),
      uncompressedBytes,
    },
    text,
  };
});

/** `zipInspection` as a Promise, rejecting as the op would. */
export const inspectZipRanged = (
  bucket: R2Bucket,
  key: string,
  formatId: string
): Promise<ZipInspection> => runOpEffect(zipInspection(bucket, key, formatId));

/** What inspecting a stored file fails with. */
export type InspectError = OpFailure | R2ReadFailed;

/** Facts (and text) of a stored zip-based, CSS or text file. */
export const inspection = (
  bucket: R2Bucket,
  key: string,
  request: InspectRequest
): Effect.Effect<InspectResult, InspectError> =>
  Effect.gen(function* () {
    if (request.mode === "zip") {
      return yield* zipInspection(bucket, key, request.formatId);
    }
    const bytes = yield* boundedRead(bucket, key, request.maxBytes);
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

/** {@link inspection} for the `inspect` op. */
export const runInspect = (
  bucket: R2Bucket,
  key: string,
  request: InspectRequest
): Promise<InspectResult> => runOpEffect(inspection(bucket, key, request));
