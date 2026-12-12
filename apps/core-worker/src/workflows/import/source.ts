import {
  MAX_IMPORT_CARDS,
  MAX_IMPORT_FILE_BYTES,
} from "@teak/shared/files/limits";
import { isValidObjectKey } from "@teak/shared/files/storage";
import { IMPORT_FAILURE, isImportMode } from "@teak/shared/importSources";
import {
  decodeMarkdownUtf8,
  MARKDOWN_CONTENT_MAX_BYTES,
  MarkdownContentError,
} from "@teak/shared/markdown";
import { Effect, Result } from "effect";
import { tryCall } from "../../boundary/call";
import {
  InvalidOpInput,
  OpFailure,
  opError,
  runOpEffect,
} from "../../opFailure";
import {
  FILES_IMPORT_PAGE_BYTES,
  FILES_IMPORT_PAGE_ITEMS,
  type FilesImportIndexParams,
  type FilesImportIndexResult,
  type FilesImportMarkdownParams,
  type FilesImportMarkdownResult,
} from "../../protocol";
import {
  ArchiveEntryTooLargeError,
  zipDirectory,
  zipEntry,
} from "../../storage/zip";
import { importJsonPage } from "./json";
import { indexOmnivoreZip, isZipSource } from "./omnivore";
import type { ParsedBookmarkItem } from "./sources/bookmarks";
import { ImportLimitExceeded } from "./sources/sourceItems";
import { parseImportSource } from "./sources/sources";

export const INVALID_MISSING_URL_COLUMN =
  `invalid_${IMPORT_FAILURE.MISSING_URL_COLUMN}` as const;

export function importIndexFailureClass(message: string): string {
  if (message === INVALID_MISSING_URL_COLUMN) {
    return IMPORT_FAILURE.MISSING_URL_COLUMN;
  }
  return /_count$/.test(message)
    ? IMPORT_FAILURE.TOO_MANY_ITEMS
    : IMPORT_FAILURE.INVALID_SOURCE;
}

export const importIndex = Effect.fn("importIndex")(function* (
  bucket: R2Bucket,
  input: unknown
) {
  if (!input || typeof input !== "object") {
    return yield* new InvalidOpInput("invalid_import_params");
  }
  const params = input as FilesImportIndexParams;
  const { sourceKey, mode, expectedSize, sourceEtag } = params;
  const cursor = params.cursor ?? 0;
  if (
    !(
      typeof sourceKey === "string" &&
      isValidObjectKey(sourceKey) &&
      isImportMode(mode) &&
      Number.isSafeInteger(expectedSize)
    ) ||
    expectedSize < 0 ||
    !Number.isSafeInteger(cursor) ||
    cursor < 0 ||
    cursor > MAX_IMPORT_CARDS ||
    (cursor > 0 && !sourceEtag) ||
    (sourceEtag !== undefined &&
      (typeof sourceEtag !== "string" || sourceEtag.length > 255))
  ) {
    return yield* new InvalidOpInput("invalid_import_params");
  }
  const meta = yield* tryCall({
    try: () => bucket.head(sourceKey),
    catch: opError,
  });
  if (!meta) {
    return yield* new OpFailure("source_not_found");
  }
  if (
    meta.size !== expectedSize ||
    (sourceEtag && sourceEtag !== meta.httpEtag)
  ) {
    return yield* new OpFailure("source_changed");
  }
  if (mode === "archive") {
    const directory = yield* zipDirectory(bucket, sourceKey, meta.httpEtag);
    const manifestEntry = directory.entries.find(
      (entry) => entry.name === "manifest.json"
    );
    if (!manifestEntry) {
      return yield* new InvalidOpInput("invalid_archive_missing_manifest");
    }
    let page = yield* importJsonPage(
      bucket,
      sourceKey,
      directory,
      manifestEntry,
      cursor
    );
    if (page.version !== 1) {
      return yield* new InvalidOpInput("invalid_archive_version");
    }
    if (!page.hasCards) {
      const cardsEntry = directory.entries.find(
        (entry) => entry.name === "cards.json"
      );
      if (!cardsEntry) {
        return yield* new InvalidOpInput("invalid_archive_missing_cards");
      }
      page = yield* importJsonPage(
        bucket,
        sourceKey,
        directory,
        cardsEntry,
        cursor
      );
      if (!page.hasCards) {
        return yield* new InvalidOpInput("invalid_archive_missing_cards");
      }
    }
    return {
      items: page.items,
      total: page.total,
      nextCursor:
        cursor + page.items.length < page.total
          ? cursor + page.items.length
          : null,
      sourceEtag: meta.httpEtag,
    };
  }
  if (
    mode === "omnivore" &&
    (yield* isZipSource(bucket, sourceKey, meta.httpEtag))
  ) {
    return yield* indexOmnivoreZip(bucket, sourceKey, meta.httpEtag, cursor);
  }
  if (meta.size > MAX_IMPORT_FILE_BYTES) {
    return yield* new OpFailure("source_too_large");
  }
  const object = yield* tryCall({
    try: () => bucket.get(sourceKey),
    catch: opError,
  });
  if (!object) {
    return yield* new OpFailure("source_not_found");
  }
  if (object.httpEtag !== meta.httpEtag) {
    yield* Effect.tryPromise({
      try: () => object.body.cancel(),
      catch: opError,
    });
    return yield* new OpFailure("source_changed");
  }
  const text = yield* Effect.tryPromise({
    try: () => object.text(),
    catch: opError,
  });
  const parsedResult = Result.try(() => parseImportSource(mode, text));
  if (Result.isFailure(parsedResult)) {
    const error = parsedResult.failure;

    if (error instanceof ImportLimitExceeded) {
      return yield* new InvalidOpInput("invalid_bookmark_count", {
        cause: error,
      });
    }
    if (
      error instanceof Error &&
      error.message === IMPORT_FAILURE.MISSING_URL_COLUMN
    ) {
      return yield* new InvalidOpInput(INVALID_MISSING_URL_COLUMN, {
        cause: error,
      });
    }
    return yield* new InvalidOpInput("invalid_import_source", { cause: error });
  }
  const parsed: ParsedBookmarkItem[] = parsedResult.success;
  if (parsed.length > MAX_IMPORT_CARDS) {
    return yield* new InvalidOpInput("invalid_bookmark_count");
  }
  const items: FilesImportIndexResult["items"] = [];
  let bytes = 0;
  for (
    let i = cursor;
    i < parsed.length && items.length < FILES_IMPORT_PAGE_ITEMS;
    i++
  ) {
    let item = { ...parsed[i], sourceIndex: i };
    let size = new TextEncoder().encode(JSON.stringify(item)).length;
    if (size > FILES_IMPORT_PAGE_BYTES) {
      item = {
        label: item.label.slice(0, 100_000),
        error: "Import item is too large",
        sourceIndex: i,
      };
      size = new TextEncoder().encode(JSON.stringify(item)).length;
    }
    if (items.length && bytes + size > FILES_IMPORT_PAGE_BYTES) {
      break;
    }
    items.push(item);
    bytes += size;
  }
  return {
    items,
    total: parsed.length,
    nextCursor:
      cursor + items.length < parsed.length ? cursor + items.length : null,
    sourceEtag: meta.httpEtag,
  };
});
export const indexImportSource = (
  bucket: R2Bucket,
  input: unknown
): Promise<FilesImportIndexResult> => runOpEffect(importIndex(bucket, input));

export const importMarkdown = Effect.fn("importMarkdown")(function* (
  bucket: R2Bucket,
  input: unknown
) {
  if (!input || typeof input !== "object") {
    return yield* new InvalidOpInput("invalid_markdown_params");
  }
  const params = input as FilesImportMarkdownParams;
  if (
    typeof params.sourceKey !== "string" ||
    !isValidObjectKey(params.sourceKey) ||
    typeof params.path !== "string" ||
    typeof params.sourceEtag !== "string" ||
    !params.sourceEtag ||
    params.sourceEtag.length > 255
  ) {
    return yield* new InvalidOpInput("invalid_markdown_params");
  }
  const directory = yield* zipDirectory(
    bucket,
    params.sourceKey,
    params.sourceEtag
  );
  const entry = directory.entries.find((item) => item.name === params.path);
  if (!entry) {
    return yield* new InvalidOpInput("invalid_archive_entry");
  }
  const read = yield* Effect.result(
    zipEntry(
      bucket,
      params.sourceKey,
      directory,
      entry,
      MARKDOWN_CONTENT_MAX_BYTES,
      Number.POSITIVE_INFINITY
    ).pipe(
      Effect.flatMap((bytes) =>
        Effect.try({
          try: () => decodeMarkdownUtf8(bytes),
          catch: (error) =>
            error instanceof MarkdownContentError ? error : opError(error),
        })
      )
    )
  );
  if (Result.isSuccess(read)) {
    return { content: read.success, type: "text" as const };
  }
  const error = read.failure;
  if (error instanceof MarkdownContentError) {
    return {
      status: "failed" as const,
      failureCode: error.code,
      failureReason: error.message,
    };
  }
  if (error instanceof ArchiveEntryTooLargeError) {
    return {
      status: "failed" as const,
      failureCode: "CONTENT_TOO_LARGE" as const,
      failureReason: error.message,
    };
  }
  if (
    error instanceof Error &&
    (error.message.startsWith("invalid_archive") ||
      (error instanceof OpFailure && error.code === "archive_parse_failed"))
  ) {
    return {
      status: "failed" as const,
      failureCode: "INVALID_ITEM" as const,
      failureReason: error.message,
    };
  }
  return yield* Effect.fail(error);
});

export const readImportMarkdown = (
  bucket: R2Bucket,
  input: unknown
): Promise<FilesImportMarkdownResult> =>
  runOpEffect(importMarkdown(bucket, input));
