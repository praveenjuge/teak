import { Effect, Result } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import {
  FETCHER_HOP_PATH,
  FETCHER_HOP_RESPONSE_HEADERS,
} from "../fetcher/src/protocol";
import { discardBody, vendorHttpClientLayer } from "../src/http/safeHttpClient";
import { rendererUnavailable } from "../src/media/mediaRenderer";

// The link fetcher Container on the E2E stack, which has no Containers. It
// answers like the missing Container (busy, `container_missing`) except for a
// hop to `http://<any address>/teak-e2e-forward/<port>/<path>`, which it
// makes to `http://127.0.0.1:<port>/<path>`: a server the spec runs. The
// Worker's own checks (the URL's structure, its address, redirects) run as
// deployed; only the Container's network request is stood in for.

export const E2E_FORWARD_SEGMENT = "teak-e2e-forward";

export const e2eForwardTarget = (url: string): string | null => {
  const parsedResult = Result.try(() => new URL(url));
  if (Result.isFailure(parsedResult)) {
    return null;
  }
  const parsed: URL = parsedResult.success;
  const match = new RegExp(
    `^/${E2E_FORWARD_SEGMENT}/(\\d{2,5})(/.*)?$`,
    "u"
  ).exec(parsed.pathname);
  if (!match) {
    return null;
  }
  return `http://127.0.0.1:${match[1]}${match[2] ?? "/"}${parsed.search}`;
};

const containerMissing = () => rendererUnavailable("container_missing");

const forward = Effect.fn("forward")(
  function* (request: Request) {
    if (
      request.method !== "POST" ||
      new URL(request.url).pathname !== FETCHER_HOP_PATH
    ) {
      return containerMissing();
    }
    const hop = (yield* Effect.tryPromise(() => request.json()).pipe(
      Effect.orElseSucceed(() => null)
    )) as {
      method?: unknown;
      url?: unknown;
    } | null;
    const target =
      typeof hop?.url === "string" ? e2eForwardTarget(hop.url) : null;
    if (!target) {
      return containerMissing();
    }
    const client = yield* HttpClient.HttpClient;
    const opened = yield* Effect.result(
      hop?.method === "HEAD" ? client.head(target) : client.get(target)
    );
    if (Result.isFailure(opened)) {
      return Response.json(
        { error: "skipped", reason: "fetch_failed" },
        { status: 422 }
      );
    }
    const upstream = opened.success;
    yield* discardBody(upstream);
    const headers = new Headers({
      [FETCHER_HOP_RESPONSE_HEADERS.status]: String(upstream.status),
    });
    const location = upstream.headers.location;
    if (location) {
      headers.set(FETCHER_HOP_RESPONSE_HEADERS.location, location);
    }
    return new Response(null, { headers, status: 200 });
  },
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
  Effect.provide(vendorHttpClientLayer)
);

export class FakeLinkFetcher {
  fetch(request: Request): Promise<Response> {
    return Effect.runPromise(forward(request), { signal: request.signal });
  }
}
