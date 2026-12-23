import { readResponseTextWithinLimit } from "@teak/api/boundedResponse";
import { type Cause, Clock, Effect, Fiber } from "effect";

const MAX_BROWSER_PREVIEW_BYTES = 1024 * 1024;
const MAX_MEMORY_CACHE_BYTES = 4 * 1024 * 1024;
const PREVIEW_CACHE_TTL_MS = 15 * 60 * 1000;

interface LoadFileTextPreviewOptions {
  fetchImpl?: typeof fetch;
  maxBytes?: number;
}

export interface FileTextPreviewRequest {
  cacheKey: string;
  fetchImpl?: typeof fetch;
  fileUrl: string;
  maxBytes?: number;
}

interface CachedPreview {
  byteLength: number;
  isExpired: () => boolean;
  source: string;
}

export const previewsAsText = (
  format: { preview: string } | null | undefined
): boolean => format?.preview === "markdown" || format?.preview === "source";

/** What a document's text is cached under: its card (a file never changes), or its URL. */
export const textPreviewKey = ({
  cardId,
  fileUrl,
}: {
  cardId?: string;
  fileUrl: string;
}): string => cardId ?? fileUrl;

const previewCache = new Map<string, CachedPreview>();
const previewRequests = new Map<
  string,
  Fiber.Fiber<string | null, Cause.UnknownError>
>();
let previewCacheBytes = 0;

export const loadFileTextPreview = (
  fileUrl: string,
  options: LoadFileTextPreviewOptions = {}
) =>
  Effect.gen(function* () {
    const maxBytes = options.maxBytes ?? MAX_BROWSER_PREVIEW_BYTES;
    const response = yield* Effect.tryPromise((signal) =>
      (options.fetchImpl ?? fetch)(fileUrl, {
        credentials: "omit",
        signal,
      })
    );
    const contentLength = Number(response.headers.get("content-length"));
    if (
      !response.ok ||
      (Number.isFinite(contentLength) && contentLength > maxBytes)
    ) {
      const body = response.body;
      if (body) {
        yield* Effect.tryPromise(() => body.cancel());
      }
      return null;
    }
    return yield* readResponseTextWithinLimit(response, maxBytes);
  });

const dropCacheEntry = (cacheKey: string) => {
  const existing = previewCache.get(cacheKey);
  if (existing) {
    previewCacheBytes -= existing.byteLength;
    previewCache.delete(cacheKey);
  }
};

export const cachedFileTextPreview = (cacheKey: string): string | undefined => {
  const cached = previewCache.get(cacheKey);
  if (!cached) {
    return;
  }
  if (cached.isExpired()) {
    dropCacheEntry(cacheKey);
    return;
  }
  previewCache.delete(cacheKey);
  previewCache.set(cacheKey, cached);
  return cached.source;
};

const cachePreview = (cacheKey: string, source: string, clock: Clock.Clock) => {
  const byteLength = new TextEncoder().encode(source).byteLength;
  dropCacheEntry(cacheKey);
  const expiresAt = clock.currentTimeMillisUnsafe() + PREVIEW_CACHE_TTL_MS;
  previewCache.set(cacheKey, {
    byteLength,
    isExpired: () => expiresAt <= clock.currentTimeMillisUnsafe(),
    source,
  });
  previewCacheBytes += byteLength;

  while (previewCacheBytes > MAX_MEMORY_CACHE_BYTES && previewCache.size > 1) {
    const oldestKey = previewCache.keys().next().value;
    if (!oldestKey) {
      break;
    }
    const oldest = previewCache.get(oldestKey);
    previewCache.delete(oldestKey);
    previewCacheBytes -= oldest?.byteLength ?? 0;
  }
};

export const requestFileTextPreview = ({
  cacheKey,
  fetchImpl,
  fileUrl,
  maxBytes,
}: FileTextPreviewRequest) =>
  Effect.gen(function* () {
    const cached = cachedFileTextPreview(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const pending = previewRequests.get(cacheKey);
    if (pending) {
      return yield* Fiber.join(pending);
    }
    // Detached: whoever else asks meanwhile waits for the same answer.
    const fiber = yield* loadFileTextPreview(fileUrl, {
      fetchImpl,
      maxBytes,
    }).pipe(
      Effect.tap((source) =>
        Effect.map(Clock.Clock, (clock) => {
          if (source !== null) {
            cachePreview(cacheKey, source, clock);
          }
        })
      ),
      Effect.forkDetach
    );
    previewRequests.set(cacheKey, fiber);
    fiber.addObserver(() => previewRequests.delete(cacheKey));
    return yield* Fiber.join(fiber);
  });
