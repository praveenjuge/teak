import { Effect } from "effect";
import { errorMessage } from "../errors";
import { sha256Hex } from "../services/crypto";

// Signed file and thumbnail reads go through the `FileReads` entrypoint,
// which has Workers Cache on (wrangler.jsonc `exports`): a hit is answered by
// Cloudflare's tiered cache without running the Worker. Each cached response
// carries a `Cache-Tag` for its R2 object; freezing or deleting the object
// purges that tag, so a deleted file leaves the cache within seconds. Purges
// only reach the cache of the entrypoint that asks, so they go through
// `FileReads.purge`.

const TAG_PREFIX = "teak-file-";

/** At most this many tags per purge call. */
const PURGE_BATCH = 100;

/** The cache tag for an R2 object key: printable ASCII, whatever the key holds. */
export const fileCacheTag = (key: string): Effect.Effect<string> =>
  Effect.map(sha256Hex(key), (digest) => `${TAG_PREFIX}${digest.slice(0, 40)}`);

export interface FileReadsPurger {
  purge: (tags: string[]) => Promise<unknown>;
}

// Set by the Worker entry (index.ts), which reads `cloudflare:workers`
// exports; this module stays importable outside the Workers runtime.
let lookupFileReads: () => unknown = () => undefined;

/** Tells purges where the `FileReads` entrypoint lives. */
export const setFileReadsLookup = (lookup: () => unknown): void => {
  lookupFileReads = lookup;
};

const fileReadsEntrypoint = (): FileReadsPurger | null => {
  const reads = lookupFileReads() as Partial<FileReadsPurger> | undefined;
  return reads && typeof reads.purge === "function"
    ? (reads as FileReadsPurger)
    : null;
};

/**
 * Drops the cached copies of these objects. Best effort: a failure is logged
 * and never fails the freeze or delete that asked, since anyone holding a
 * signed link already has the file until the link expires.
 */
export const purgeFileCache = (
  keys: readonly string[]
): Effect.Effect<void> => {
  const reads = fileReadsEntrypoint();
  if (!reads || keys.length === 0) {
    return Effect.void;
  }
  return Effect.gen(function* () {
    const tags = yield* Effect.forEach(keys, fileCacheTag);
    for (let start = 0; start < tags.length; start += PURGE_BATCH) {
      const batch = tags.slice(start, start + PURGE_BATCH);
      yield* Effect.tryPromise(() => reads.purge(batch));
    }
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() =>
        console.error("[core-worker] file cache purge failed", {
          error: errorMessage(error),
          keys: keys.length,
        })
      )
    )
  );
};
