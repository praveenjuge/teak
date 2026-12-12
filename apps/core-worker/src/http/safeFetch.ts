import { Data, Effect, Exit } from "effect";
import {
  assertUrlStructureSafe,
  type DnsResolver,
  detectIpVersion,
  isBlockedIp,
  MAX_REDIRECTS,
  type PinnedFetch,
  RedirectError,
  SAFE_FETCH_TIMEOUT_MS,
  SsrfError,
} from "../../../../packages/shared/files/ssrf";

class SafeFetchFailed extends Data.TaggedError("SafeFetchFailed")<{
  readonly cause: unknown;
  readonly message: string;
}> {}

const asFailure = (cause: unknown) =>
  cause instanceof SsrfError
    ? cause
    : new SafeFetchFailed({
        cause,
        message: cause instanceof Error ? cause.message : String(cause),
      });

/** A host is safe only if *every* address the resolver returns is public. */
const resolveSafeUrl = Effect.fnUntraced(function* (
  rawUrl: string,
  resolveDns: DnsResolver
) {
  const url = yield* Effect.try({
    try: () => assertUrlStructureSafe(rawUrl),
    catch: asFailure,
  });
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (detectIpVersion(hostname) !== 0) {
    return { addresses: [hostname], url };
  }
  const addresses = yield* Effect.tryPromise({
    try: () => resolveDns(hostname),
    catch: () =>
      new SsrfError(
        "dns_resolution_failed",
        `Could not resolve hostname: ${hostname}`
      ),
  });
  if (addresses.length === 0) {
    return yield* Effect.fail(
      new SsrfError(
        "dns_resolution_failed",
        `Hostname did not resolve: ${hostname}`
      )
    );
  }
  for (const address of addresses) {
    if (isBlockedIp(address)) {
      return yield* Effect.fail(
        new SsrfError(
          "blocked_address",
          `Hostname ${hostname} resolves to a non-public address (${address})`
        )
      );
    }
  }
  return { addresses, url };
});

export const assertUrlIsSafe = (url: string, resolveDns: DnsResolver) =>
  Effect.map(resolveSafeUrl(url, resolveDns), (resolved) => resolved.url);

/** Follow redirects manually, checking every hop and keeping its deadline through body reads. */
export const safeFetchEffect = Effect.fnUntraced(function* (
  rawUrl: string,
  resolveDns: DnsResolver,
  init: RequestInit = {},
  pinnedFetch?: PinnedFetch,
  maxRedirects = MAX_REDIRECTS,
  hopTimeoutMs = SAFE_FETCH_TIMEOUT_MS
) {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { addresses, url } = yield* resolveSafeUrl(currentUrl, resolveDns);
    const timeout = AbortSignal.timeout(hopTimeoutMs);
    const response = yield* Effect.tryPromise({
      try: (interrupt) => {
        const signal = AbortSignal.any(
          init.signal ? [init.signal, timeout, interrupt] : [timeout, interrupt]
        );
        const options = { ...init, redirect: "manual" as const, signal };
        if (pinnedFetch) {
          return pinnedFetch(currentUrl, addresses, options);
        }
        // biome-ignore lint/plugin/no-promise-code: The fetch transport itself must dispatch the validated hop without re-entering HttpClient.
        return fetch(currentUrl, options);
      },
      catch: asFailure,
    });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || location === null) {
      return { finalUrl: url.href, response };
    }
    const body = response.body;
    if (body) {
      yield* Effect.ignore(Effect.tryPromise(() => body.cancel()));
    }
    if (hop === maxRedirects) {
      return yield* Effect.fail(
        new RedirectError(
          "too_many_redirects",
          `Exceeded ${maxRedirects} redirects starting from ${rawUrl}`
        )
      );
    }
    const next = URL.parse(location, currentUrl);
    if (!next) {
      return yield* Effect.fail(
        new RedirectError(
          "invalid_redirect",
          `Invalid redirect target: ${location}`
        )
      );
    }
    currentUrl = next.href;
  }
  return yield* Effect.fail(
    new RedirectError("too_many_redirects", "Exceeded redirect limit")
  );
});

class BodyReadError extends Data.TaggedError("BodyReadError")<{
  readonly message: string;
}> {}

export const readBodyWithLimitEffect = Effect.fnUntraced(function* (
  response: Response,
  maxBytes: number
) {
  if (!(Number.isSafeInteger(maxBytes) && maxBytes >= 0)) {
    return yield* Effect.fail(
      new BodyReadError({
        message: "maxBytes must be a non-negative safe integer",
      })
    );
  }
  const body = response.body;
  if (!body) {
    const bytes = new Uint8Array(
      yield* Effect.tryPromise({
        try: () => response.arrayBuffer(),
        catch: asFailure,
      })
    );
    if (bytes.byteLength > maxBytes) {
      return yield* Effect.fail(
        new BodyReadError({ message: `body_too_large: ${bytes.byteLength}` })
      );
    }
    return bytes;
  }
  return yield* Effect.acquireUseRelease(
    Effect.try({ try: () => body.getReader(), catch: asFailure }),
    (reader) =>
      Effect.gen(function* () {
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (true) {
          const { done, value } = yield* Effect.tryPromise({
            try: () => reader.read(),
            catch: asFailure,
          });
          if (done) {
            break;
          }
          total += value.byteLength;
          if (total > maxBytes) {
            return yield* Effect.fail(
              new BodyReadError({ message: `body_too_large: ${total}` })
            );
          }
          chunks.push(value);
        }
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return bytes;
      }),
    (reader, exit) =>
      Effect.gen(function* () {
        if (Exit.isFailure(exit)) {
          yield* Effect.ignore(Effect.tryPromise(() => reader.cancel()));
        }
        reader.releaseLock();
      })
  );
});
