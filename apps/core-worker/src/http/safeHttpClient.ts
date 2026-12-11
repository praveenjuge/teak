/**
 * Teak's one wrapper around Effect's `HttpClient` for reaching other sites.
 * `effect/http` is marked unstable, so everything that sends a request to a
 * third party builds its client here and a breaking minor release touches
 * this file alone.
 */
import {
  type DnsResolver,
  type PinnedFetch,
  safeFetch,
} from "@teak/shared/files/ssrf";
import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { TEAKBOT_USER_AGENT } from "../userAgent";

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
  async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const { response } = await safeFetch(url, resolveDns, init, pinnedFetch);
    return response;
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
 * syndication, WorkOS, App Store Connect): plain fetch, since the host isn't
 * user input, and no trace headers.
 */
export const vendorHttpClientLayer: Layer.Layer<HttpClient.HttpClient> =
  FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.TracerPropagationEnabled, false))
  );
