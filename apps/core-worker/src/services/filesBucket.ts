import { Context, Data, Effect, Layer } from "effect";
import { retrying } from "../retry";
import {
  isTransientR2Error,
  R2_READ_ATTEMPTS,
  r2ReadDelayMs,
} from "../storage/r2Retry";

/** An R2 read still failed after its retries, or failed for good. */
export class R2ReadFailed extends Data.TaggedError("R2ReadFailed")<{
  cause: unknown;
  key: string;
}> {}

export interface FilesBucketShape {
  /** The raw binding. Writes go through the deletion gate, not here. */
  readonly bucket: R2Bucket;
  /** The object's body, or null when there's none; transient errors retried. */
  readonly get: (
    key: string
  ) => Effect.Effect<R2ObjectBody | null, R2ReadFailed>;
  /** The object's metadata, or null when there's none; transient errors retried. */
  readonly head: (key: string) => Effect.Effect<R2Object | null, R2ReadFailed>;
}

const read = <T>(span: string, key: string, run: () => Promise<T>) =>
  retrying(run, {
    attempts: R2_READ_ATTEMPTS,
    delayMs: r2ReadDelayMs,
    isRetryable: isTransientR2Error,
  }).pipe(
    Effect.mapError((cause) => new R2ReadFailed({ cause, key })),
    Effect.withSpan(span, { attributes: { "r2.key": key } })
  );

/**
 * The files bucket, `BUCKET`, for reads: the same retries `retryingReads`
 * gives a Promise caller.
 */
export class FilesBucket extends Context.Service<
  FilesBucket,
  FilesBucketShape
>()("teak/FilesBucket") {
  static readonly make = (bucket: R2Bucket): FilesBucketShape => ({
    bucket,
    get: (key) => read("FilesBucket.get", key, () => bucket.get(key)),
    head: (key) => read("FilesBucket.head", key, () => bucket.head(key)),
  });

  /** Built per request, from that request's `env.BUCKET`. */
  static readonly layer = (bucket: R2Bucket) =>
    Layer.succeed(FilesBucket, FilesBucket.make(bucket));
}
