import { afterEach, describe, expect, test } from "bun:test";
import { createTeakClient } from "./index";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const page = () =>
  Response.json({ items: [], pageInfo: { hasMore: false, nextCursor: null } });

/** The span names of every OTLP export the global fetch received. */
const otlpSpans = () => {
  const exports: { traceId: string; name: string; keys: string[] }[] = [];
  globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    for (const resource of body.resourceSpans ?? []) {
      for (const scope of resource.scopeSpans ?? []) {
        for (const span of scope.spans ?? []) {
          exports.push({
            traceId: span.traceId,
            name: span.name,
            keys: (span.attributes ?? []).map((a: { key: string }) => a.key),
          });
        }
      }
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  }) as typeof fetch;
  return exports;
};

describe("Promise client tracing", () => {
  test("off by default: no traceparent, nothing exported", async () => {
    const exported = otlpSpans();
    const headers: (string | null)[] = [];
    const client = createTeakClient({
      fetch: ((_input: unknown, init?: RequestInit) => {
        headers.push(new Headers(init?.headers).get("traceparent"));
        return Promise.resolve(page());
      }) as typeof fetch,
      tokenProvider: { getAccessToken: () => "token" },
    });
    await client.cards.list({ limit: 1 });
    expect(headers).toEqual([null]);
    expect(exported).toEqual([]);
  });

  test("traceUrl exports each call's spans and carries the trace to /v1", async () => {
    const exported = otlpSpans();
    const traceparents: string[] = [];
    const client = createTeakClient({
      fetch: ((input: unknown, init?: RequestInit) => {
        const request = input instanceof Request ? input : undefined;
        const header =
          request?.headers.get("traceparent") ??
          new Headers(init?.headers).get("traceparent");
        traceparents.push(header ?? "");
        return Promise.resolve(page());
      }) as typeof fetch,
      tokenProvider: { getAccessToken: () => "token" },
      traceUrl: "https://teak.example/api/otlp/v1/traces",
    });
    await client.cards.list({ limit: 1 });
    expect(traceparents[0]).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    const traceId = traceparents[0]?.split("-")[1];
    expect(exported.length).toBeGreaterThan(0);
    expect(exported.every((span) => span.traceId === traceId)).toBe(true);
    // Only exportable attributes leave: never the URL or its query.
    const keys = exported.flatMap((span) => span.keys);
    expect(keys).not.toContain("url.full");
    expect(keys).not.toContain("url.query");
  });
});
