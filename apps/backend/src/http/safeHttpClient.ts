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

export interface SafeHttpDeps {
  pinnedFetch?: PinnedFetch;
  resolveDns: DnsResolver;
}

const checkedFetch = ({
  pinnedFetch,
  resolveDns,
}: SafeHttpDeps): typeof globalThis.fetch =>
  ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    return Effect.runPromise(
      safeFetchEffect(url, resolveDns, init, pinnedFetch).pipe(
        Effect.map(({ response }) => response)
      ),
      { signal: init?.signal ?? undefined }
    );
  }) as typeof globalThis.fetch;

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

export const vendorHttpClient = (
  fetcher?: typeof globalThis.fetch
): Layer.Layer<HttpClient.HttpClient> =>
  vendorHttpClientLayer.pipe(
    Layer.provide(
      Layer.succeed(
        FetchHttpClient.Fetch,
        fetcher ??
          (((input: RequestInfo | URL, init?: RequestInit) =>
            // eslint-disable-next-line teak/no-promise-code -- A vendor transport must dispatch through the platform fetch active at request time.
            globalThis.fetch(input, init)) as typeof globalThis.fetch)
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
