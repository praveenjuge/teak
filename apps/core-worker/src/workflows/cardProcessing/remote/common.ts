import type { LinkCategoryDetail } from "@teak/shared";
import { SsrfError } from "@teak/shared/files/ssrf";
import { Data, Duration, Effect, Option, Schema, Stream } from "effect";
import {
  HttpClient,
  type HttpClientError,
  type HttpClientResponse,
} from "effect/http";
import { errorMessage } from "../../../errors";
import { throughHostCircuit } from "../../../http/hostBreaker";
import {
  discardBody,
  type SafeHttpDeps,
  safeHttpClientLayer,
} from "../../../http/safeHttpClient";
import { sanitizeText } from "../../../linkPreview/parsing";
import { runObserved } from "../../../services/observability";

/** How the Worker reaches another site: pinned to a checked address. */
export interface RemoteFetchDeps extends SafeHttpDeps {
  takeArxivSlot?: () => Promise<boolean>;
  timeoutMs?: number;
}

export const REMOTE_FETCH_TIMEOUT_MS = 10_000;
export const REMOTE_MAX_BYTES = 256 * 1024;
export const REMOTE_SUMMARY_MAX_LENGTH = 4000;
const FACT_VALUE_MAX_LENGTH = 200;

export interface RemoteResponse {
  status: number;
  text: string | null;
}

/** The site refused the request: an HTTP status that isn't 2xx. */
export class RemoteRefused extends Data.TaggedError("RemoteRefused")<{
  status: number;
  url: string;
}> {}

/**
 * The answer is over the byte limit. `declared` when its content-length said
 * so up front, so `status` is the site's; otherwise it was found while
 * reading.
 */
export class RemoteTooLarge extends Data.TaggedError("RemoteTooLarge")<{
  declared: boolean;
  maxBytes: number;
  status: number;
  url: string;
}> {}

/** The SSRF rules refused the address or a redirect (`SsrfError.reason`). */
export class RemoteBlocked extends Data.TaggedError("RemoteBlocked")<{
  reason: string;
  url: string;
}> {}

/** No answer within the lookup's time, body included. */
export class RemoteTimedOut extends Data.TaggedError("RemoteTimedOut")<{
  timeoutMs: number;
  url: string;
}> {}

/** DNS, the connection or the body read failed. */
export class RemoteUnreachable extends Data.TaggedError("RemoteUnreachable")<{
  cause: unknown;
  url: string;
}> {}

/** The site answered, but not with JSON. */
export class RemoteBadJson extends Data.TaggedError("RemoteBadJson")<{
  status: number;
  url: string;
}> {}

/** The site answered JSON, but not in the shape Teak reads. */
export class RemoteBadShape extends Data.TaggedError("RemoteBadShape")<{
  issue: string;
  status: number;
  url: string;
}> {}

/**
 * The host's circuit is open: it stopped answering a moment ago, so Teak
 * isn't asking it again yet (`http/hostBreaker.ts`).
 */
export class RemoteHostPaused extends Data.TaggedError("RemoteHostPaused")<{
  url: string;
}> {}

export type RemoteFetchError =
  | RemoteBlocked
  | RemoteHostPaused
  | RemoteRefused
  | RemoteTimedOut
  | RemoteTooLarge
  | RemoteUnreachable;

export type RemoteJsonError = RemoteBadJson | RemoteBadShape | RemoteFetchError;

export interface RemoteTextOptions {
  accept: string;
  headers?: Record<string, string>;
  maxBytes?: number;
}

/** Turns the client's failure into why the lookup failed. */
const requestFailure =
  (url: string) =>
  (error: HttpClientError.HttpClientError): RemoteFetchError => {
    const cause =
      error.reason._tag === "TransportError" ? error.reason.cause : error;
    return cause instanceof SsrfError
      ? new RemoteBlocked({ reason: cause.reason, url })
      : new RemoteUnreachable({ cause, url });
  };

/** The body's bytes, failing as soon as they pass `maxBytes`. */
const readLimited = (
  response: HttpClientResponse.HttpClientResponse,
  url: string,
  maxBytes: number
): Effect.Effect<Uint8Array, RemoteFetchError> =>
  response.stream.pipe(
    Stream.mapError(requestFailure(url)),
    Stream.runFoldEffect(
      () => ({ chunks: [] as Uint8Array[], size: 0 }),
      (read, chunk) => {
        const size = read.size + chunk.byteLength;
        if (size > maxBytes) {
          return Effect.fail(
            new RemoteTooLarge({
              declared: false,
              maxBytes,
              status: response.status,
              url,
            })
          );
        }
        read.chunks.push(chunk);
        return Effect.succeed({ chunks: read.chunks, size });
      }
    ),
    Effect.map(({ chunks, size }) => {
      const body = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return body;
    })
  );

const isOk = (status: number) => status >= 200 && status < 300;

/**
 * Whether a failure says the host is down: no answer in time, no connection,
 * or a 5xx or 429. A refused address or a 4xx is about the request.
 */
const hostDown = (error: RemoteFetchError): boolean => {
  switch (error._tag) {
    case "RemoteTimedOut":
    case "RemoteUnreachable":
      return true;
    case "RemoteRefused":
      return error.status >= 500 || error.status === 429;
    default:
      return false;
  }
};

/**
 * Lets go of an answer we won't read. Closing the scope aborts the request
 * too, but cancelling says so to the body's source straight away.
 */
/**
 * A site's answer as text, with why it failed when it did. The request goes
 * through `safeHttpClientLayer`; closing the scope aborts it, so an answer
 * turned away is never read.
 */
export const remoteText = (
  url: string,
  deps: RemoteFetchDeps,
  { accept, headers, maxBytes = REMOTE_MAX_BYTES }: RemoteTextOptions
): Effect.Effect<{ status: number; text: string }, RemoteFetchError> => {
  const timeoutMs = deps.timeoutMs ?? REMOTE_FETCH_TIMEOUT_MS;
  return Effect.gen(function* () {
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
    const response = yield* client
      .get(url, { headers: { ...headers, accept } })
      .pipe(Effect.mapError(requestFailure(url)));
    const { status } = response;
    if (!isOk(status)) {
      yield* discardBody(response);
      return yield* new RemoteRefused({ status, url });
    }
    if (Number(response.headers["content-length"]) > maxBytes) {
      yield* discardBody(response);
      return yield* new RemoteTooLarge({
        declared: true,
        maxBytes,
        status,
        url,
      });
    }
    const body = yield* readLimited(response, url, maxBytes);
    return { status, text: new TextDecoder().decode(body) };
  }).pipe(
    Effect.scoped,
    Effect.provide(safeHttpClientLayer(deps)),
    // One limit for the request and the body: the timeout interrupts both.
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () => Effect.fail(new RemoteTimedOut({ timeoutMs, url })),
    }),
    throughHostCircuit(url, hostDown, () => new RemoteHostPaused({ url }))
  );
};

/** JSON from another site: site details, social posts, oEmbed answers. */
export const remoteJson = <T>(
  url: string,
  deps: RemoteFetchDeps,
  { maxBytes }: { maxBytes?: number } = {}
): Effect.Effect<{ data: T; status: number }, RemoteJsonError> =>
  remoteText(url, deps, { accept: "application/json", maxBytes }).pipe(
    Effect.flatMap(({ status, text }) =>
      Effect.try({
        try: () => ({ data: JSON.parse(text) as T, status }),
        catch: () => new RemoteBadJson({ status, url }),
      })
    )
  );

/**
 * JSON from another site, decoded with `schema`: an answer that isn't JSON
 * fails as `RemoteBadJson`, one that isn't the shape the schema describes as
 * `RemoteBadShape`. Sites change their answers without notice, so schemas here
 * mark most fields `looseField` and only fail on what the reader can't do
 * without.
 */
export const remoteJsonAs = <S extends Schema.Decoder<unknown>>(
  schema: S,
  url: string,
  deps: RemoteFetchDeps,
  options: { maxBytes?: number } = {}
): Effect.Effect<{ data: S["Type"]; status: number }, RemoteJsonError> =>
  remoteJson<unknown>(url, deps, options).pipe(
    Effect.flatMap(({ data, status }) =>
      Schema.decodeUnknownEffect(schema)(data).pipe(
        Effect.map((decoded) => ({ data: decoded, status })),
        Effect.mapError(
          (error) => new RemoteBadShape({ issue: error.message, status, url })
        )
      )
    )
  );

/**
 * An optional field that reads as missing when a site sends something other
 * than `schema` describes, so one odd field doesn't cost the whole answer.
 */
export const looseField = <S extends Schema.Top>(schema: S) =>
  Schema.optional(
    schema.pipe(Schema.catchDecoding(() => Effect.succeed(Option.none())))
  );

/**
 * The status the Promise helpers answer for a failure: the site's when it
 * answered and was turned away, 0 when no answer was usable.
 */
export const remoteFailureStatus = (error: RemoteJsonError): number => {
  switch (error._tag) {
    case "RemoteRefused":
    case "RemoteBadJson":
    case "RemoteBadShape":
      return error.status;
    case "RemoteTooLarge":
      return error.declared ? error.status : 0;
    default:
      return 0;
  }
};

const failureMessage = (error: RemoteJsonError): string => {
  switch (error._tag) {
    case "RemoteUnreachable":
      return errorMessage(error.cause);
    case "RemoteBlocked":
      return error.reason;
    default:
      return error._tag;
  }
};

/** Logs the failures that had no HTTP answer, as the lookups always have. */
export const logRemoteFailure = (
  error: RemoteJsonError
): Effect.Effect<void> =>
  remoteFailureStatus(error) === 0
    ? Effect.logWarning("[remote] Site lookup failed", {
        reason: error._tag,
        message: failureMessage(error),
      })
    : Effect.void;

/** `effect`'s value, or `fallback` (logged as above) when the lookup failed. */
export const orRemoteFallback =
  <B>(fallback: B) =>
  <A, E extends RemoteJsonError>(
    effect: Effect.Effect<A, E>
  ): Effect.Effect<A | B> =>
    effect.pipe(
      Effect.catch((error: RemoteJsonError) =>
        logRemoteFailure(error).pipe(Effect.as(fallback))
      )
    );

export const fetchRemoteText = (
  url: string,
  deps: RemoteFetchDeps,
  options: RemoteTextOptions
): Promise<RemoteResponse> =>
  runObserved(
    remoteText(url, deps, options).pipe(
      Effect.catch((error: RemoteFetchError) =>
        logRemoteFailure(error).pipe(
          Effect.as({ status: remoteFailureStatus(error), text: null })
        )
      )
    )
  );

export const fetchRemoteJson = <T>(
  url: string,
  deps: RemoteFetchDeps,
  options: { maxBytes?: number } = {}
): Promise<{ data: T | null; status: number }> =>
  runObserved(
    remoteJson<T>(url, deps, options).pipe(
      Effect.catch((error: RemoteJsonError) =>
        logRemoteFailure(error).pipe(
          Effect.as({ data: null, status: remoteFailureStatus(error) })
        )
      )
    )
  );

export const factValue = (value: unknown): string | undefined =>
  typeof value === "string" || typeof value === "number"
    ? sanitizeText(String(value), FACT_VALUE_MAX_LENGTH)
    : undefined;

export const summaryText = (value: unknown): string | undefined =>
  typeof value === "string"
    ? sanitizeText(value, REMOTE_SUMMARY_MAX_LENGTH)
    : undefined;

export const httpsUrlOn = (
  value: unknown,
  host: string
): string | undefined => {
  if (typeof value !== "string") {
    return;
  }
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    return url.protocol === "https:" &&
      (hostname === host || hostname.endsWith(`.${host}`))
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
};

export const formatAuthors = (names: string[]): string | undefined => {
  const kept = names.map((name) => name.trim()).filter(Boolean);
  if (kept.length === 0) {
    return;
  }
  return kept.length > 3
    ? `${kept.slice(0, 3).join(", ")} et al.`
    : kept.join(", ");
};

export const buildFacts = (
  entries: [label: string, value: string | undefined][]
): LinkCategoryDetail[] | undefined => {
  const facts = entries.flatMap(([label, value]) =>
    value ? [{ label, value }] : []
  );
  return facts.length > 0 ? facts : undefined;
};

/**
 * JSON-LD nodes, with the ones a page nests under `@graph` brought up: a list
 * of nodes, or a single node object.
 */
export const jsonLdNodes = (entities: unknown[]): unknown[] =>
  entities.flatMap((entity) => {
    const graph = (entity as Record<string, unknown> | null)?.["@graph"];
    if (Array.isArray(graph)) {
      return [entity, ...graph];
    }
    return graph && typeof graph === "object" ? [entity, graph] : [entity];
  });

export type {
  RemoteDetails,
  RemoteSource,
} from "@teak/shared/linkCategory/remoteDetails";
