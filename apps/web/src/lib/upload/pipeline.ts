import {
  Cause,
  Duration,
  Effect,
  Exit,
  Option,
  Predicate,
  Ref,
  Schedule,
  Schema,
} from "effect";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";

// Uploads as Effects. A PUT to storage is one Effect with a deadline per
// attempt and retries on a Schedule; a large file's parts go up a few at a
// time; and cancelling is interruption, which aborts every request still in
// flight (the HttpClient hands each fetch the fiber's signal).

/** An attempt that stopped responding before its deadline. */
export class UploadTimedOut extends Schema.TaggedError<UploadTimedOut>()(
  "UploadTimedOut",
  {}
) {
  override get message() {
    return "The upload stopped responding. Check your connection and try again.";
  }
}

/** Storage answered the PUT with a status outside 2xx. */
export class UploadRefused extends Schema.TaggedError<UploadRefused>()(
  "UploadRefused",
  { status: Schema.Number }
) {
  override get message() {
    return `Upload failed with status ${this.status}`;
  }
}

/** Storage took a part but sent back no ETag to join it by. */
export class UploadPartUnreadable extends Schema.TaggedError<UploadPartUnreadable>()(
  "UploadPartUnreadable",
  { partNumber: Schema.Number }
) {
  override get message() {
    return `Upload part ${this.partNumber} returned no ETag`;
  }
}

/** The request never got an answer (offline, DNS, CORS). */
export class UploadUnreachable extends Schema.TaggedError<UploadUnreachable>()(
  "UploadUnreachable",
  { cause: Schema.Defect() }
) {
  override get message() {
    return this.cause instanceof Error
      ? this.cause.message
      : "The upload couldn't reach storage";
  }
}

/** A step around the PUTs (signing, recording, finishing) failed. */
export class UploadStepFailed extends Schema.TaggedError<UploadStepFailed>()(
  "UploadStepFailed",
  { cause: Schema.Defect(), step: Schema.String }
) {}

export type PutError = UploadTimedOut | UploadRefused | UploadUnreachable;

/** Whether `error` (or what it wraps) is a browser abort. */
export const isAbortError = (error: unknown): boolean => {
  let current = error;
  for (let depth = 0; depth < 4 && Predicate.isObject(current); depth += 1) {
    if ("name" in current && current.name === "AbortError") {
      return true;
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
};

// A PUT that stalls (a captive portal, a dropped Wi-Fi link) never settles on
// its own, so each attempt gets a deadline: a minute, plus time to send the
// body at about 0.4 Mbit/s.
const ATTEMPT_BASE = Duration.minutes(1);
const SLOWEST_BYTES_PER_SECOND = 50_000;

/** How long one attempt to send `bytes` may take. */
export const uploadAttemptTimeout = (bytes: number): Duration.Duration =>
  Duration.sum(
    ATTEMPT_BASE,
    Duration.seconds(Math.ceil(Math.max(0, bytes) / SLOWEST_BYTES_PER_SECOND))
  );

const retriableStatus = (status: number) =>
  status === 408 || status === 429 || status >= 500;

const retriable = (error: PutError) =>
  error._tag === "UploadRefused"
    ? retriableStatus(error.status)
    : !isAbortError(error);

/** Two more tries after the first, 300 ms then 900 ms later. */
export const uploadRetrySchedule = Schedule.exponential("300 millis", 3);

/** The ETag storage gave a PUT, if any. */
export const uploadEtag = (
  response: HttpClientResponse.HttpClientResponse
): string | undefined => response.headers.etag;

/**
 * PUTs `body` to a signed storage URL: each attempt has a deadline for its
 * size, and timeouts, network failures, 408, 429 and 5xx are tried twice
 * more. No trace headers: a signed URL and the bucket's CORS rules take
 * none.
 */
export const putUpload = Effect.fn("upload.put")(
  function* (url: string, body: Blob, contentType?: string) {
    const client = yield* HttpClient.HttpClient;
    let request = HttpClientRequest.put(url).pipe(
      HttpClientRequest.setBody(HttpBody.raw(body))
    );
    if (contentType) {
      request = HttpClientRequest.setHeader(
        request,
        "Content-Type",
        contentType
      );
    }
    const attempt = client.execute(request).pipe(
      Effect.mapError((error) => new UploadUnreachable({ cause: error })),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed(response)
          : Effect.fail(new UploadRefused({ status: response.status }))
      ),
      Effect.timeoutOrElse({
        duration: uploadAttemptTimeout(body.size),
        orElse: () => Effect.fail(new UploadTimedOut()),
      })
    );
    return yield* attempt.pipe(
      Effect.retry({
        schedule: uploadRetrySchedule,
        times: 2,
        while: retriable,
      })
    );
  },
  Effect.provideService(HttpClient.TracerPropagationEnabled, false)
);

/** One part of a multipart upload, by its number and signed URL. */
export interface PartTarget {
  readonly partNumber: number;
  readonly url: string;
}

/** A part storage took, ready to record. */
export interface SentPart {
  readonly etag: string;
  readonly partNumber: number;
  readonly size: number;
}

/**
 * Sends `parts` of `file` (each `partSize` long), `concurrency` at a time,
 * recording each with `record` as it lands and reporting the bytes sent so
 * far with `onBytes`. The first failure interrupts the parts still going.
 */
export const putParts = Effect.fn("upload.parts")(function* <E, R>(options: {
  readonly concurrency: number;
  readonly contentType?: string;
  readonly file: Blob;
  readonly onBytes?: (sent: number, partsDone: number) => void;
  readonly partSize: number;
  readonly parts: readonly PartTarget[];
  readonly record: (part: SentPart) => Effect.Effect<unknown, E, R>;
}) {
  const { concurrency, contentType, file, onBytes, partSize, parts, record } =
    options;
  const progress = yield* Ref.make({ bytes: 0, parts: 0 });
  yield* Effect.forEach(
    parts,
    Effect.fnUntraced(function* (part) {
      const start = (part.partNumber - 1) * partSize;
      const chunk = file.slice(
        start,
        Math.min(start + partSize, file.size),
        contentType
      );
      const response = yield* putUpload(part.url, chunk, contentType);
      const etag = uploadEtag(response);
      if (!etag) {
        return yield* new UploadPartUnreadable({
          partNumber: part.partNumber,
        });
      }
      yield* record({ etag, partNumber: part.partNumber, size: chunk.size });
      const done = yield* Ref.updateAndGet(progress, (sent) => ({
        bytes: sent.bytes + chunk.size,
        parts: sent.parts + 1,
      }));
      onBytes?.(done.bytes, done.parts);
    }),
    { concurrency, discard: true }
  );
});

/** A Promise step (a `/v1` mutation) as an Effect that fails typed. */
export const uploadStep = <A, E>(
  step: string,
  run: () => Effect.Effect<A, E>
) =>
  Effect.suspend(run).pipe(
    Effect.mapError((cause) => new UploadStepFailed({ cause, step }))
  );

/** What a failed upload stands for: the step's own error, or the failure. */
export const uploadFailureOf = (error: unknown): unknown =>
  Predicate.isTagged(error, "UploadStepFailed")
    ? (error as UploadStepFailed).cause
    : error;

/** What a cancelled upload rejects with: a DOM-style `AbortError`. */
export const uploadCancelled = () =>
  new DOMException("Upload cancelled", "AbortError");

/**
 * Runs an upload Effect for Promise code, over the browser's `fetch`.
 * Aborting `signal` interrupts it (and every request in flight) and rejects
 * with an `AbortError`; a failure rejects with what it stands for
 * (`uploadFailureOf`).
 */
// biome-ignore lint/plugin/no-promise-code: the upload Promise must reject with a DOM AbortError or the original step failure.
export async function runUpload<A, E>(
  upload: Effect.Effect<A, E, HttpClient.HttpClient>,
  signal?: AbortSignal
): Promise<A> {
  const exit = await Effect.runPromiseExit(
    Effect.provide(upload, FetchHttpClient.layer),
    signal ? { signal } : undefined
  );
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  if (signal?.aborted || Cause.hasInterruptsOnly(exit.cause)) {
    throw uploadCancelled();
  }
  const failure = Cause.findErrorOption(exit.cause);
  throw Option.isSome(failure)
    ? uploadFailureOf(failure.value)
    : Cause.squash(exit.cause);
}
