import { describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Exit, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { makeV1Client, V1Bearer } from "../src/client";
import { isExportableAttribute, traceExport } from "../src/tracing";

interface Sent {
  body: string;
  headers: Record<string, string>;
  url: string;
}

const EXPORT_URL = "https://teak.test/api/otlp/v1/traces";

const listCards = Effect.fnUntraced(function* (traced: boolean) {
  const sent: Sent[] = [];
  const fakeFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const request = new Request(input, init);
        sent.push({
          body: yield* Effect.promise(() => request.clone().text()),
          headers: Object.fromEntries(request.headers),
          url: request.url,
        });
        return request.url === EXPORT_URL
          ? new Response("{}", { status: 200 })
          : new Response(
              JSON.stringify({
                items: [],
                pageInfo: { hasMore: false, nextCursor: null },
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
      })
    )) as typeof fetch;
  const http = Layer.succeed(FetchHttpClient.Fetch, fakeFetch).pipe(
    Layer.provideMerge(FetchHttpClient.layer)
  );
  const tracing = traced
    ? traceExport({
        sampleRate: 1,
        serviceName: "teak-test",
        url: EXPORT_URL,
      })
    : Layer.empty;
  const exit = yield* Effect.promise(() =>
    Effect.runPromiseExit(
      makeV1Client({ baseUrl: "https://teak.test/api" }).pipe(
        Effect.flatMap((client) =>
          client.call("listCards", { query: { q: "private soup recipe" } })
        ),
        Effect.withSpan("library.search", {
          attributes: { "teak.surface": "test", "search.text": "soup" },
        }),
        Effect.provideService(V1Bearer, "teak_key"),
        Effect.provide(Layer.provideMerge(tracing, http))
      )
    )
  );
  return { exit, sent };
});

describe("traceExport", () => {
  it.live(
    "carries the trace into /v1 and exports the spans when the scope closes",
    () =>
      Effect.gen(function* () {
        const { exit, sent } = yield* listCards(true);
        expect(Exit.isSuccess(exit)).toBe(true);
        const call = sent.find((request) => request.url.includes("/v1/cards"));
        const traceparent = call?.headers.traceparent ?? "";
        expect(traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);

        const exported = sent.find((request) => request.url === EXPORT_URL);
        expect(exported?.headers["content-type"]).toContain("application/json");
        const body = JSON.parse(exported?.body ?? "{}");
        const spans = body.resourceSpans[0].scopeSpans[0].spans as Array<{
          attributes: Array<{ key: string }>;
          name: string;
          traceId: string;
        }>;
        const names = spans.map((span) => span.name);
        expect(names).toContain("library.search");
        const traceId = traceparent.split("-")[1];
        expect(spans.every((span) => span.traceId === traceId)).toBe(true);
        // Nothing that could hold what someone searched for leaves the device.
        const keys = spans.flatMap((span) => span.attributes.map((a) => a.key));
        expect(keys).toContain("teak.surface");
        expect(keys).toContain("http.request.method");
        expect(keys).not.toContain("search.text");
        expect(
          keys.some((key) => key.startsWith("url.") && key !== "url.scheme")
        ).toBe(false);
        expect(exported?.body).not.toContain("soup");
      })
  );

  it.live("sends no trace headers without it", () =>
    Effect.gen(function* () {
      const { exit, sent } = yield* listCards(false);
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.headers.traceparent).toBeUndefined();
      expect(sent[0]?.headers.b3).toBeUndefined();
    })
  );
});

describe("isExportableAttribute", () => {
  test("keeps methods, statuses, routes and teak.* keys, nothing else", () => {
    for (const key of [
      "http.request.method",
      "http.response.status_code",
      "http.route",
      "teak.operation",
    ]) {
      expect(isExportableAttribute(key)).toBe(true);
    }
    for (const key of [
      "url.full",
      "url.query",
      "url.path",
      "http.request.header.authorization",
      "user_agent.original",
      "search.text",
    ]) {
      expect(isExportableAttribute(key)).toBe(false);
    }
  });
});
