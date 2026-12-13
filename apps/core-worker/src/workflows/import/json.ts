import { MAX_IMPORT_CARDS } from "@teak/shared/files/limits";
import { Effect, Sink, Stream } from "effect";
import { JsonArray } from "effect/encoding";
import { InvalidOpInput, OpFailure } from "../../opFailure";
import {
  FILES_IMPORT_PAGE_BYTES,
  FILES_IMPORT_PAGE_ITEMS,
  type FilesImportIndexItem,
} from "../../protocol";
import {
  type ZipCentralEntry,
  type ZipDirectory,
  type ZipError,
  zipEntryStream,
} from "../../storage/zip";

const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_JSON_DEPTH = 64;
const MAX_SCALAR_LENGTH = 256;

export interface ImportJsonPage {
  hasCards: boolean;
  items: FilesImportIndexItem[];
  total: number;
  version: unknown;
}

const VERSION_KEYS = new Set(['"version"', '"exportVersion"']);
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u;

const numberOf = (raw: string): number | undefined => {
  const text = raw.trim();
  return JSON_NUMBER.test(text) ? Number(text) : undefined;
};

/**
 * Reads the top-level scalars of a JSON object as its text streams past,
 * keeping only `version` and `exportVersion`. It doesn't validate: JsonArray
 * reads the same text and fails on anything malformed.
 */
class TopLevelScan {
  readonly values = new Map<string, unknown>();
  private depth = 0;
  private string: "outside" | "inside" | "escape" = "outside";
  private text = "";
  private key: string | undefined;
  private scalar: string | undefined;

  feed(chunk: string) {
    for (const char of chunk) {
      this.step(char);
    }
  }

  private step(char: string) {
    if (this.string !== "outside") {
      if (this.string === "escape") {
        this.string = "inside";
      } else if (char === "\\") {
        this.string = "escape";
      } else if (char === '"') {
        this.string = "outside";
      }
      this.keep(char);
      return;
    }
    if (char === '"') {
      this.string = "inside";
      if (this.depth === 1 && this.scalar === undefined) {
        this.text = "";
      }
      this.keep(char);
      return;
    }
    if (char === "{" || char === "[") {
      this.depth += 1;
      this.scalar = undefined;
      return;
    }
    if (char === "}" || char === "]") {
      if (this.depth === 1) {
        this.endScalar();
      }
      this.depth -= 1;
      return;
    }
    if (this.depth !== 1) {
      return;
    }
    if (char === ":") {
      this.key = this.text.trim();
      this.text = "";
      this.scalar = "";
    } else if (char === ",") {
      this.endScalar();
    } else {
      this.keep(char);
    }
  }

  private keep(char: string) {
    if (this.depth !== 1) {
      return;
    }
    if (this.scalar === undefined) {
      if (this.text.length < MAX_SCALAR_LENGTH) {
        this.text += char;
      }
    } else if (this.scalar.length < MAX_SCALAR_LENGTH) {
      this.scalar += char;
    }
  }

  private endScalar() {
    if (
      this.key !== undefined &&
      this.scalar !== undefined &&
      VERSION_KEYS.has(this.key)
    ) {
      this.values.set(this.key.slice(1, -1), numberOf(this.scalar));
    }
    this.key = undefined;
    this.scalar = undefined;
    this.text = "";
  }
}

const refusal = (error: JsonArray.JsonArrayError) => {
  if (error.kind === "Limit") {
    return new InvalidOpInput(
      error.message.includes("maxDepth")
        ? "invalid_archive_json_depth"
        : "invalid_archive_json_value_size"
    );
  }
  if (error.kind === "Pointer" && error.message.startsWith("Duplicate key")) {
    return new InvalidOpInput("invalid_archive_duplicate_cards");
  }
  return new OpFailure("archive_parse_failed", { cause: error });
};

const noCards = (error: JsonArray.JsonArrayError) =>
  error.kind === "Pointer" && !error.message.startsWith("Duplicate key");

const peelStart = Effect.fnUntraced(function* (
  text: Stream.Stream<string, ZipError>
) {
  let rest = text;
  let seen = "";
  while (true) {
    const [first, after] = yield* Stream.peel(rest, Sink.head<string>());
    if (first._tag === "None") {
      return { first: undefined, text: Stream.make(seen) };
    }
    seen += first.value;
    rest = after;
    const start = seen.trimStart()[0];
    if (start) {
      return { first: start, text: Stream.concat(Stream.make(seen), rest) };
    }
  }
});

export const importJsonPage = (
  bucket: R2Bucket,
  key: string,
  directory: ZipDirectory,
  entry: ZipCentralEntry,
  cursor: number
): Effect.Effect<ImportJsonPage, OpFailure | ZipError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const entries = new Map(
        directory.entries.map((value) => [value.name, value])
      );
      const { first, text } = yield* peelStart(
        zipEntryStream(bucket, key, directory, entry, MAX_ENTRY_BYTES).pipe(
          Stream.decodeText
        )
      );
      if (first === undefined) {
        return yield* new OpFailure("archive_parse_failed");
      }
      const rootArray = first === "[";
      const scan = new TopLevelScan();
      const items: FilesImportIndexItem[] = [];
      let total = 0;
      let pageBytes = 0;
      let full = false;
      const take = (value: unknown) =>
        Effect.suspend(() => {
          const sourceIndex = total++;
          if (total > MAX_IMPORT_CARDS) {
            return Effect.fail(
              new InvalidOpInput("invalid_archive_card_count")
            );
          }
          if (sourceIndex < cursor || full) {
            return Effect.void;
          }
          const item: FilesImportIndexItem = { sourceIndex, card: value };
          const raw = value as { file?: { path?: unknown } } | null;
          if (typeof raw?.file?.path === "string") {
            const file = entries.get(raw.file.path);
            if (file && !file.name.endsWith("/")) {
              item.file = {
                path: file.name,
                uncompressedSize: file.uncompressedSize,
              };
            }
          }
          const size = new TextEncoder().encode(JSON.stringify(item)).length;
          if (size > FILES_IMPORT_PAGE_BYTES) {
            item.card = undefined;
            item.error = "Import item is too large";
            item.label = `Item ${sourceIndex + 1}`;
          }
          const boundedSize = new TextEncoder().encode(
            JSON.stringify(item)
          ).length;
          if (
            items.length &&
            (pageBytes + boundedSize > FILES_IMPORT_PAGE_BYTES ||
              items.length >= FILES_IMPORT_PAGE_ITEMS)
          ) {
            full = true;
            return Effect.void;
          }
          items.push(item);
          pageBytes += boundedSize;
          return Effect.void;
        });
      const read = yield* text.pipe(
        Stream.tap((chunk) =>
          Effect.sync(() => {
            if (!rootArray) {
              scan.feed(chunk);
            }
          })
        ),
        Stream.pipeThroughChannel(
          JsonArray.decodeString({
            pointer: rootArray ? "" : "/cards",
            maxDepth: MAX_JSON_DEPTH,
            maxElementSize: FILES_IMPORT_PAGE_BYTES,
          })
        ),
        Stream.runForEach(take),
        Effect.as(true),
        Effect.catchIf(JsonArray.isJsonArrayError, (error) =>
          !rootArray && noCards(error)
            ? Effect.succeed(false)
            : Effect.fail(refusal(error))
        )
      );
      return {
        hasCards: read,
        items: read ? items : [],
        total: read ? total : 0,
        version: scan.values.get("version") ?? scan.values.get("exportVersion"),
      };
    })
  );

/** `importJsonPage` as a Promise: an R2 read failure throws its cause. */
export const readImportJson = (
  bucket: R2Bucket,
  key: string,
  directory: ZipDirectory,
  entry: ZipCentralEntry,
  cursor: number
): Promise<ImportJsonPage> =>
  Effect.runPromise(
    importJsonPage(bucket, key, directory, entry, cursor).pipe(
      Effect.catchTag("R2ReadFailed", (failed) => Effect.die(failed.cause))
    )
  );
