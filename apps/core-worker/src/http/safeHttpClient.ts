/**
 * Teak's one wrapper around Effect's `HttpClient` for reaching other sites.
 * `effect/http` is marked unstable, so everything that sends a request to a
 * third party builds its client here and a breaking minor release touches
 * this file alone.
 */
import type { DnsResolver, PinnedFetch } from "@teak/shared/files/ssrf";
import { Effect, Layer, Option } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { TEAKBOT_USER_AGENT } from "../userAgent";
import { safeFetchEffect } from "./safeFetch";

/** How a request reaches another site: pinned to an address the SSRF rules checked. */
export interface SafeHttpDeps {
  pinnedFetch?: PinnedFetch;
  resolveDns: DnsResolver;
}

/**
 * A `fetch` that only reaches public addresses: every hop is resolved and
 * checked by `safeFetch`, which follows redirects itself.
 */
const checkedFetch =
  ({ pinnedFetch, resolveDns }: SafeHttpDeps): typeof globalThis.fetch =>
  (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return Effect.runPromise(
      safeFetchEffect(url, resolveDns, init, pinnedFetch).pipe(
        Effect.map(({ response }) => response)
      ),
      { signal: init?.signal ?? undefined }
    );
  };

/**
 * The `HttpClient` for third-party sites: fetch over `safeFetch`, Teakbot's
 * user agent, and no trace headers (a site we read has no business seeing
 * Teak's trace ids). The client span is still recorded.
 */
export const safeHttpClientLayer = (
  deps: SafeHttpDeps
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.map(
      Effect.service(HttpClient.HttpClient),
      HttpClient.mapRequest(
        HttpClientRequest.setHeader("user-agent", TEAKBOT_USER_AGENT)
      )
    )
  ).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide([
      Layer.succeed(FetchHttpClient.Fetch, checkedFetch(deps)),
      Layer.succeed(HttpClient.TracerPropagationEnabled, false),
    ])
  );

/**
 * The `HttpClient` for a fixed vendor API Teak chose (X's oEmbed and
 * syndication, DNS over HTTPS, WorkOS, GitHub, PostHog): plain fetch, since the host isn't
 * user input, and no trace headers.
 */
export const vendorHttpClientLayer: Layer.Layer<HttpClient.HttpClient> =
  FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.TracerPropagationEnabled, false))
  );

/**
 * `vendorHttpClientLayer` over a given `fetch` (a test's fake server), or
 * over whatever `globalThis.fetch` is when each request is sent.
 */
export const vendorHttpClient = (
  fetcher?: typeof globalThis.fetch
): Layer.Layer<HttpClient.HttpClient> =>
  vendorHttpClientLayer.pipe(
    Layer.provide(
      Layer.succeed(
        FetchHttpClient.Fetch,
        fetcher ??
          ((input: RequestInfo | URL, init?: RequestInit) =>
            // biome-ignore lint/plugin/no-promise-code: A vendor transport must dispatch through the platform fetch active at request time.
            globalThis.fetch(input, init))
      )
    )
  );

/** Cancels an answer's body Teak won't read, so the connection is freed. */
export const discardBody = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.suspend(() => {
    const body = Option.getOrUndefined(
      HttpClientResponse.toWeb(response)
    )?.body;
    return body
      ? Effect.ignore(Effect.tryPromise(() => body.cancel()))
      : Effect.void;
  });
