import type { DnsResolver, PinnedFetch } from "@teak/shared/files/ssrf";
import { FILES_UPLOAD_MAX_BYTES } from "@teak/shared/files/storage";
import { Effect, Option } from "effect";
import { FETCHER_STREAM_MAX_TIMEOUT_MS } from "../../../fetcher/src/protocol";
import { ObjectWriteBlockedError } from "../../deletionGate";
import { safeFetchEffect } from "../../http/safeFetch";
import { TEAKBOT_USER_AGENT } from "../../userAgent";
import { call, type StepCallFailed } from "../step";

/** Tracking redirects stack up in front of episodes; each hop is checked. */
export const EPISODE_MAX_REDIRECTS = 8;
const PART_BYTES = 8 * 1024 * 1024;
export const EPISODE_DOWNLOAD_TIMEOUT_MS = FETCHER_STREAM_MAX_TIMEOUT_MS;

export type EpisodeDownload =
  | { bytes: number; contentType: string; stored: true }
  | { reason: "blocked" | "not_audio" | "too_large"; stored: false };

export interface EpisodeDownloadDeps {
  pinnedFetch: PinnedFetch;
  resolveDns: DnsResolver;
  timeoutMs?: number;
}

export const episodeContentType = (header: string | null): string | null => {
  const type = header?.split(";")[0]?.trim().toLowerCase();
  if (!type) {
    return null;
  }
  return type.startsWith("audio/") || type === "video/mp4" ? type : null;
};

const blocked: EpisodeDownload = { reason: "blocked", stored: false };

const streamParts = Effect.fnUntraced(function* (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  upload: R2MultipartUpload,
  maxBytes: number
) {
  const parts: R2UploadedPart[] = [];
  // R2 requires all but the last part to be the same size.
  const part = new Uint8Array(PART_BYTES);
  let fill = 0;
  let total = 0;
  const flush = (bytes: Uint8Array) =>
    call(() => upload.uploadPart(parts.length + 1, bytes.slice())).pipe(
      Effect.uninterruptible,
      Effect.tap((sent) =>
        Effect.sync(() => {
          parts.push(sent);
        })
      )
    );
  while (true) {
    const { done, value } = yield* call(() => reader.read());
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      return { reason: "too_large", stored: false } as const;
    }
    let offset = 0;
    while (offset < value.byteLength) {
      const taken = Math.min(PART_BYTES - fill, value.byteLength - offset);
      part.set(value.subarray(offset, offset + taken), fill);
      fill += taken;
      offset += taken;
      if (fill === PART_BYTES) {
        yield* flush(part);
        fill = 0;
      }
    }
  }
  if (total === 0) {
    return { reason: "not_audio", stored: false } as const;
  }
  if (fill > 0) {
    yield* flush(part.subarray(0, fill));
  }
  return { bytes: total, parts, stored: true } as const;
});

export const downloadEpisodeToR2 = (
  bucket: R2Bucket,
  key: string,
  url: string,
  deps: EpisodeDownloadDeps,
  maxBytes = FILES_UPLOAD_MAX_BYTES
): Effect.Effect<EpisodeDownload, StepCallFailed> => {
  const timeoutMs = deps.timeoutMs ?? EPISODE_DOWNLOAD_TIMEOUT_MS;
  return Effect.gen(function* () {
    const fetched = yield* Effect.acquireRelease(
      safeFetchEffect(
        url,
        deps.resolveDns,
        {
          headers: {
            accept: "audio/*, video/mp4",
            "user-agent": TEAKBOT_USER_AGENT,
          },
          signal: AbortSignal.timeout(timeoutMs),
        },
        deps.pinnedFetch,
        EPISODE_MAX_REDIRECTS,
        timeoutMs
      ),
      ({ response }) => {
        const body = response.body;
        return body && !response.bodyUsed
          ? Effect.ignore(call(() => body.cancel()))
          : Effect.void;
      },
      { interruptible: true }
    ).pipe(Effect.option);
    if (Option.isNone(fetched)) {
      return blocked;
    }
    const { response } = fetched.value;
    const body = response.body;
    if (!(response.ok && body)) {
      return blocked;
    }
    const contentType = episodeContentType(
      response.headers.get("content-type")
    );
    if (!contentType) {
      return { reason: "not_audio", stored: false } as const;
    }
    if (Number(response.headers.get("content-length")) > maxBytes) {
      return { reason: "too_large", stored: false } as const;
    }

    let committed = false;
    const upload = yield* Effect.acquireRelease(
      call(() =>
        bucket.createMultipartUpload(key, { httpMetadata: { contentType } })
      ),
      (open) =>
        committed ? Effect.void : Effect.ignore(call(() => open.abort()))
    );
    return yield* Effect.gen(function* () {
      const reader = yield* Effect.acquireRelease(
        call(() => body.getReader()),
        (open) =>
          Effect.ignore(call(() => open.cancel())).pipe(
            Effect.ensuring(Effect.sync(() => open.releaseLock()))
          )
      );
      const result = yield* streamParts(reader, upload, maxBytes);
      if (!result.stored) {
        return result;
      }
      // R2 cannot interrupt a write. Wait for its result before deciding whether to abort.
      yield* Effect.uninterruptible(
        call(() => upload.complete(result.parts)).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              committed = true;
            })
          )
        )
      );
      return { bytes: result.bytes, contentType, stored: true } as const;
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("[podcastAudio] episode download or upload broke", {
          message: error.message,
        }).pipe(Effect.as(blocked))
      )
    );
  }).pipe(
    Effect.scoped,
    Effect.catchIf(
      (error) => error.cause instanceof ObjectWriteBlockedError,
      () => Effect.succeed(blocked)
    ),
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () => Effect.succeed(blocked),
    })
  );
};
