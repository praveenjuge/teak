import {
  assertUrlStructureSafe,
  detectIpVersion,
  isBlockedIp,
  type PinnedFetch,
  SsrfError,
} from "@teak/shared/files/ssrf";
import { Effect, Result } from "effect";
import { createDohLookup, DNS_NXDOMAIN, type DnsLookup } from "./dns";
import { RendererUnavailable } from "./media/containerPool";
import type { LinkFetcherEnv } from "./media/linkFetcher";
import { discardResponse } from "./media/linkFetcher";
import { createContainerPinnedFetch } from "./media/pinnedHop";
import { InvalidOpInput } from "./opFailure";
import {
  FILES_LINK_CHECK_MAX_REDIRECTS,
  FILES_LINK_CHECK_MAX_URL_LENGTH,
  FILES_LINK_CHECK_TIMEOUT_MS,
  type FilesLinkCheckParams,
  type FilesLinkCheckReason,
  type FilesLinkCheckResult,
} from "./protocol";
import { TEAKBOT_USER_AGENT } from "./userAgent";

// The `check-link` op: is a saved link's page still there? It answers `dead`
// only for a 404 or 410 after redirects, or a domain that no longer exists.
// Anything it can't be sure of is `unsure`, so the original opens: a false
// "dead" would hide a live page behind an old copy. It never reads R2 and
// never uses Browser Rendering.

/** A GET only needs the headers; the hop reads at most one byte past this. */
const GET_MAX_BYTES = 1;

export const parseLinkCheckParams = (
  params: Record<string, unknown>
): FilesLinkCheckParams => {
  const { url } = params;
  if (
    typeof url !== "string" ||
    url.length === 0 ||
    url.length > FILES_LINK_CHECK_MAX_URL_LENGTH ||
    !/^https?:\/\//iu.test(url)
  ) {
    throw new InvalidOpInput("invalid_link_check_params");
  }
  return { url };
};

type HostAnswer =
  | { addresses: string[]; kind: "addresses" }
  | { kind: "gone" }
  | { kind: "unsure"; reason: FilesLinkCheckReason };

const resolveHost = Effect.fnUntraced(function* (
  lookup: DnsLookup,
  hostname: string
): Effect.fn.Return<HostAnswer> {
  if (detectIpVersion(hostname) !== 0) {
    return { addresses: [hostname], kind: "addresses" };
  }
  const answers = yield* Effect.forEach(
    ["A", "AAAA"] as const,
    (type) =>
      Effect.result(
        Effect.tryPromise((signal) => lookup(hostname, type, signal))
      ),
    { concurrency: 2 }
  );
  if (
    answers.every(
      (answer) =>
        Result.isSuccess(answer) && answer.success.status === DNS_NXDOMAIN
    )
  ) {
    return { kind: "gone" };
  }
  const addresses = answers.flatMap((answer) =>
    Result.isSuccess(answer) && answer.success.status === 0
      ? answer.success.addresses
      : []
  );
  if (addresses.length === 0) {
    return { kind: "unsure", reason: "dns_error" };
  }
  if (addresses.some(isBlockedIp)) {
    return { kind: "unsure", reason: "blocked" };
  }
  return { addresses, kind: "addresses" };
});

const unsure = (
  reason: FilesLinkCheckReason,
  httpStatus?: number
): FilesLinkCheckResult => ({
  outcome: "unsure",
  reason,
  ...(httpStatus === undefined ? {} : { httpStatus }),
});

export const classifyLinkStatus = (status: number): FilesLinkCheckResult => {
  if (status === 404 || status === 410) {
    return { httpStatus: status, outcome: "dead", reason: `http_${status}` };
  }
  if (status >= 200 && status < 300) {
    return { httpStatus: status, outcome: "alive", reason: "ok" };
  }
  return unsure("http_status", status);
};

const failureReason = (error: unknown): FilesLinkCheckReason => {
  if (error instanceof SsrfError) {
    return "blocked";
  }
  if (error instanceof RendererUnavailable) {
    return "fetcher_unavailable";
  }
  return "fetch_failed";
};

const isRedirect = (response: Response) =>
  response.status >= 300 &&
  response.status < 400 &&
  response.headers.has("location");

export interface LinkCheckDeps {
  hop: PinnedFetch;
  lookup: DnsLookup;
  timeoutMs?: number;
}

const followLink = Effect.fnUntraced(function* (
  url: string,
  { hop, lookup }: LinkCheckDeps
): Effect.fn.Return<FilesLinkCheckResult> {
  let current = url;
  for (let redirects = 0; ; redirects += 1) {
    const parsedResult = Result.try(() => assertUrlStructureSafe(current));
    if (Result.isFailure(parsedResult)) {
      return unsure("blocked");
    }
    const parsed: URL = parsedResult.success;
    const host = yield* resolveHost(
      lookup,
      parsed.hostname.replace(/^\[|\]$/gu, "")
    );
    if (host.kind === "gone") {
      return { outcome: "dead", reason: "dns" };
    }
    if (host.kind === "unsure") {
      return unsure(host.reason);
    }
    const send = (method: "GET" | "HEAD") =>
      Effect.tryPromise((signal) =>
        hop(current, host.addresses, {
          headers: { accept: "*/*", "user-agent": TEAKBOT_USER_AGENT },
          method,
          redirect: "manual",
          signal,
        })
      );
    const answer = yield* Effect.result(
      send("HEAD").pipe(
        Effect.flatMap((response) =>
          response.status === 405 || response.status === 501
            ? discardResponse(response).pipe(Effect.andThen(send("GET")))
            : Effect.succeed(response)
        )
      )
    );
    if (Result.isFailure(answer)) {
      return unsure(failureReason(answer.failure.cause));
    }
    const response = answer.success;
    yield* discardResponse(response);
    if (!isRedirect(response)) {
      return classifyLinkStatus(response.status);
    }
    if (redirects === FILES_LINK_CHECK_MAX_REDIRECTS) {
      return unsure("redirects", response.status);
    }
    const currentResult = Result.try(() =>
      new URL(response.headers.get("location") as string, current).toString()
    );
    if (Result.isFailure(currentResult)) {
      return unsure("redirects", response.status);
    }
    current = currentResult.success;
  }
});

/**
 * Checks one link within `timeoutMs` (3.5 s): its host, then a HEAD (or a
 * GET where HEAD isn't allowed) through the link fetcher, following up to
 * five redirects, each one checked again.
 */
const checkedLink = ({ url }: FilesLinkCheckParams, deps: LinkCheckDeps) =>
  followLink(url, deps).pipe(
    Effect.timeoutOrElse({
      duration: deps.timeoutMs ?? FILES_LINK_CHECK_TIMEOUT_MS,
      orElse: () => Effect.succeed(unsure("timeout")),
    })
  );

export const checkLink = (params: FilesLinkCheckParams, deps: LinkCheckDeps) =>
  Effect.runPromise(checkedLink(params, deps));

export const checkLinkOp = (
  env: LinkFetcherEnv,
  params: Record<string, unknown>
) =>
  checkedLink(parseLinkCheckParams(params), {
    hop: createContainerPinnedFetch(env, {
      maxBytes: GET_MAX_BYTES,
      timeoutMs: FILES_LINK_CHECK_TIMEOUT_MS,
    }),
    lookup: createDohLookup(),
  });
