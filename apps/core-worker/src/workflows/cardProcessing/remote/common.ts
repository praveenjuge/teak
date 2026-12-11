import type { LinkCategoryDetail } from "@teak/shared";
import {
  type DnsResolver,
  type PinnedFetch,
  readBodyWithLimit,
  SsrfError,
  safeFetch,
} from "@teak/shared/files/ssrf";
import { Data, Duration, Effect } from "effect";
import { errorMessage } from "../../../errors";
import { sanitizeText } from "../../../linkPreview/parsing";
import { TEAKBOT_USER_AGENT } from "../../../userAgent";

/** How the Worker reaches another site: pinned to a checked address. */
export interface RemoteFetchDeps {
  pinnedFetch?: PinnedFetch;
  resolveDns: DnsResolver;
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

export type RemoteFetchError =
  | RemoteBlocked
  | RemoteRefused
  | RemoteTimedOut
  | RemoteTooLarge
  | RemoteUnreachable;

export type RemoteJsonError = RemoteBadJson | RemoteFetchError;

export interface RemoteTextOptions {
  accept: string;
  headers?: Record<string, string>;
  maxBytes?: number;
}

const BODY_TOO_LARGE = /^body_too_large\b/u;

/** A site's answer as text, with why it failed when it did. */
export const remoteText = (
  url: string,
  deps: RemoteFetchDeps,
  { accept, headers, maxBytes = REMOTE_MAX_BYTES }: RemoteTextOptions
): Effect.Effect<{ status: number; text: string }, RemoteFetchError> => {
  const timeoutMs = deps.timeoutMs ?? REMOTE_FETCH_TIMEOUT_MS;
  // One signal for the request and the body: the timeout interrupts both.
  return Effect.tryPromise({
    try: (signal) =>
      safeFetch(
        url,
        deps.resolveDns,
        {
          headers: { ...headers, accept, "user-agent": TEAKBOT_USER_AGENT },
          signal,
        },
        deps.pinnedFetch
      ),
    catch: (cause): RemoteFetchError =>
      cause instanceof SsrfError
        ? new RemoteBlocked({ reason: cause.reason, url })
        : new RemoteUnreachable({ cause, url }),
  }).pipe(
    Effect.flatMap(({ response }) => {
      const { status } = response;
      const declaredLength = Number(response.headers.get("content-length"));
      if (!response.ok || declaredLength > maxBytes) {
        const refused = response.ok
          ? new RemoteTooLarge({ declared: true, maxBytes, status, url })
          : new RemoteRefused({ status, url });
        return Effect.promise(
          () =>
            response.body?.cancel().catch(() => undefined) ?? Promise.resolve()
        ).pipe(Effect.andThen(Effect.fail(refused)));
      }
      return Effect.tryPromise({
        try: () => readBodyWithLimit(response, maxBytes),
        catch: (cause): RemoteFetchError =>
          BODY_TOO_LARGE.test(errorMessage(cause))
            ? new RemoteTooLarge({ declared: false, maxBytes, status, url })
            : new RemoteUnreachable({ cause, url }),
      }).pipe(
        Effect.map((body) => ({
          status,
          text: new TextDecoder().decode(body),
        }))
      );
    }),
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () => Effect.fail(new RemoteTimedOut({ timeoutMs, url })),
    })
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
 * The status the Promise helpers answer for a failure: the site's when it
 * answered and was turned away, 0 when no answer was usable.
 */
export const remoteFailureStatus = (error: RemoteJsonError): number => {
  switch (error._tag) {
    case "RemoteRefused":
    case "RemoteBadJson":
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
    ? Effect.sync(() =>
        console.warn("[remote] Site lookup failed", {
          reason: error._tag,
          message: failureMessage(error),
        })
      )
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
  Effect.runPromise(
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
  Effect.runPromise(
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
