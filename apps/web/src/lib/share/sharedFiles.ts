import { Effect } from "effect";
import {
  SHARE_CACHE,
  SHARE_FILE_NAME_HEADER,
  SHARE_FILE_PREFIX,
  SHARE_FILES_MISSING,
} from "./sharedContent";

const fileIndex = (url: string) => Number(url.split("/").at(-1));

const sharedRequests = (storage: CacheStorage | undefined, id: string) =>
  Effect.gen(function* () {
    if (!storage || id === SHARE_FILES_MISSING || id.includes("/")) {
      return null;
    }
    const cache = yield* Effect.tryPromise(() => storage.open(SHARE_CACHE));
    const prefix = `${SHARE_FILE_PREFIX}${id}/`;
    const requests = (yield* Effect.tryPromise(() => cache.keys()))
      .filter((request) => new URL(request.url).pathname.startsWith(prefix))
      .sort((a, b) => fileIndex(a.url) - fileIndex(b.url));
    return { cache, requests };
  });

/**
 * Reads the files the service worker kept for share `id` from Cache Storage,
 * in the order they were shared, and deletes them unless `keep` is set (the
 * library keeps them while it asks whether to save them, so a reload asks
 * again). Null when they're gone: expired, shared on another device, or
 * never kept.
 */
export const takeSharedFiles = (
  storage: CacheStorage | undefined,
  id: string,
  { keep = false }: { keep?: boolean } = {}
) =>
  Effect.gen(function* () {
    const shared = yield* sharedRequests(storage, id);
    if (!shared) {
      return null;
    }
    const files: File[] = [];
    for (const request of shared.requests) {
      const response = yield* Effect.tryPromise(() =>
        shared.cache.match(request)
      );
      if (response) {
        const blob = yield* Effect.tryPromise(() => response.blob());
        const name = yield* Effect.try(() =>
          decodeURIComponent(
            response.headers.get(SHARE_FILE_NAME_HEADER) ?? "file"
          )
        );
        files.push(new File([blob], name, { type: blob.type }));
      }
      if (!keep) {
        yield* Effect.tryPromise(() => shared.cache.delete(request));
      }
    }
    return files.length > 0 ? files : null;
  });

export const discardSharedFiles = (
  storage: CacheStorage | undefined,
  id: string
) =>
  Effect.gen(function* () {
    const shared = yield* sharedRequests(storage, id);
    if (!shared) {
      return;
    }
    for (const request of shared.requests) {
      yield* Effect.tryPromise(() => shared.cache.delete(request));
    }
  });
