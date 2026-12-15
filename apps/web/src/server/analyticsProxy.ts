import { Effect, Option } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { resolveAnalyticsProxyTarget } from "@/lib/posthog-config";

/**
 * Same-origin PostHog proxy at /app/ingest. It never sits behind sign-in, and it
 * drops the browser's cookies: Teak's session must not reach a third party,
 * and the large WorkOS cookie overflows the asset bucket's 8 KB header limit.
 * PostHog's answer is handed back as sent (status, caching headers and the
 * body, streamed), redirects included. None for any other path.
 */
export const analyticsProxy = Effect.fn("web.analyticsProxy")(function* (
  request: Request
) {
  const target = resolveAnalyticsProxyTarget(new URL(request.url));
  if (!target) {
    return Option.none<Response>();
  }
  yield* Effect.annotateCurrentSpan("url.full", target.toString());
  const client = yield* HttpClient.HttpClient;
  const outgoing = HttpClientRequest.fromWeb(request).pipe(
    HttpClientRequest.setUrl(target),
    HttpClientRequest.removeHeader("cookie"),
    HttpClientRequest.removeHeader("host")
  );
  const response = yield* client.execute(outgoing).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    // A third party: no trace headers.
    Effect.provideService(HttpClient.TracerPropagationEnabled, false)
  );
  return HttpClientResponse.toWeb(response);
});
