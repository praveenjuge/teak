import {
  afterEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect, Option } from "effect";
import {
  forwardMetrics,
  forwardTraces,
  OTLP_MAX_BODY_BYTES,
  OTLP_METRICS_PATH,
  OTLP_TRACES_PATH,
} from "../backend/tracing/otlpProxy";
import { runEntryPoint } from "../boundary/entry";
import { makeRouter, route } from "../boundary/router";
import {
  inVaultTrace,
  POSTHOG_METRICS_URL,
  POSTHOG_TRACES_URL,
  sampledParent,
} from "./clientTraces";
import { Vaults } from "./vaults";

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const PARENT_ID = "00f067aa0ba902b7";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

interface Sent {
  body: string;
  headers: Headers;
  url: string;
}

const captureFetch = (status = 200) => {
  const sent: Sent[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const request = new Request(input, init);
        sent.push({
          body: yield* Effect.promise(() => request.text()),
          headers: request.headers,
          url: request.url,
        });
        return new Response("{}", {
          status,
          headers: { "content-type": "application/json" },
        });
      })
    )) as typeof fetch;
  return sent;
};

const invocation = () => {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: {
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise);
      },
      passThroughOnException: () => undefined,
      props: {},
    },
    settled: () => Promise.all(pending),
  };
};

const router = makeRouter([
  route("GET", "/cards/:id", () =>
    Effect.succeed(new Response("ok")).pipe(
      Effect.withSpan("vault.read", {
        attributes: { "teak.operation": "getCard", "url.full": "secret" },
      })
    )
  ),
  route("GET", "/vault", () =>
    Vaults.use((vaults) =>
      vaults.call("u1", (_vault, trace) => new Response(trace ?? "none"))
    )
  ),
  route("POST", OTLP_TRACES_PATH, ({ request }) => forwardTraces(request)),
  route("POST", OTLP_METRICS_PATH, ({ request }) => forwardMetrics(request)),
]);

const app = {
  request: (
    path: string,
    init: RequestInit,
    env: never,
    ctx: ReturnType<typeof invocation>["ctx"]
  ) => {
    const request = new Request(new URL(path, "http://localhost"), init);
    return runEntryPoint(
      { ctx, env },
      Effect.map(
        router({ ctx, env, request }),
        (routed) => routed ?? new Response(null, { status: 404 })
      )
    );
  },
};

const env = (token?: string) =>
  ({
    USER_VAULT: { getByName: () => ({}) },
    ...(token ? { POSTHOG_PROJECT_TOKEN: token } : {}),
  }) as never;

const traceparent = (flags: "00" | "01") =>
  `00-${TRACE_ID}-${PARENT_ID}-${flags}`;

const exportedSpans = (sent: Sent[]) =>
  sent
    .filter((request) => request.url === POSTHOG_TRACES_URL)
    .flatMap(
      (request) =>
        (
          JSON.parse(request.body) as {
            resourceSpans: {
              scopeSpans: {
                spans: {
                  attributes: { key: string }[];
                  name: string;
                  parentSpanId: string;
                  traceId: string;
                }[];
              }[];
            }[];
          }
        ).resourceSpans
    )
    .flatMap((resource) => resource.scopeSpans)
    .flatMap((scope) => scope.spans);

describe("sampledParent", () => {
  it("reads a sampled traceparent and ignores an unsampled one", () => {
    const sampled = sampledParent(
      new Headers({ traceparent: traceparent("01") })
    );
    expect(Option.getOrThrow(sampled).traceId).toBe(TRACE_ID);
    expect(
      Option.isNone(
        sampledParent(new Headers({ traceparent: traceparent("00") }))
      )
    ).toBe(true);
    expect(Option.isNone(sampledParent(new Headers()))).toBe(true);
  });
});

describe("a route in an app's sampled trace", () => {
  it.live("exports its spans to PostHog in the app's trace, allow-listed", () =>
    Effect.gen(function* () {
      const sent = captureFetch();
      const { ctx, settled } = invocation();
      const response = yield* Effect.promise(() =>
        app.request(
          "/cards/c1",
          { headers: { traceparent: traceparent("01") } },
          env("phc_test"),
          ctx
        )
      );
      expect(yield* Effect.promise(() => response.text())).toBe("ok");
      yield* Effect.promise(() => settled());
      const posted = sent.filter((r) => r.url === POSTHOG_TRACES_URL);
      expect(posted).toHaveLength(1);
      expect(posted[0]?.headers.get("authorization")).toBe("Bearer phc_test");
      const spans = exportedSpans(sent);
      expect(spans.map((span) => span.name).sort()).toEqual([
        "GET /cards/:id",
        "vault.read",
      ]);
      expect(spans.every((span) => span.traceId === TRACE_ID)).toBe(true);
      const route = spans.find((span) => span.name === "GET /cards/:id");
      expect(route?.parentSpanId).toBe(PARENT_ID);
      const keys = spans.flatMap((span) => span.attributes.map((a) => a.key));
      expect(keys).toContain("teak.operation");
      expect(keys).toContain("http.route");
      expect(keys).not.toContain("url.full");
    })
  );

  it.live(
    "exports nothing when the app didn't sample, or there's no token",
    () =>
      Effect.gen(function* () {
        const sent = captureFetch();
        for (const [headers, token] of [
          [{ traceparent: traceparent("00") }, "phc_test"],
          [{}, "phc_test"],
          [{ traceparent: traceparent("01") }, undefined],
        ] as const) {
          const { ctx, settled } = invocation();
          const response = yield* Effect.promise(() =>
            app.request("/cards/c1", { headers }, env(token), ctx)
          );
          expect(response.status).toBe(200);
          yield* Effect.promise(() => settled());
        }
        expect(sent.filter((r) => r.url === POSTHOG_TRACES_URL)).toHaveLength(
          0
        );
      })
  );
});

describe("the trace into the vault", () => {
  it.live(
    "a vault call in an exported trace hands the vault its traceparent",
    () =>
      Effect.gen(function* () {
        captureFetch();
        for (const [flags, token, expected] of [
          ["01", "phc_test", new RegExp(`^00-${TRACE_ID}-[0-9a-f]{16}-01$`)],
          ["00", "phc_test", /^none$/],
          ["01", undefined, /^none$/],
        ] as const) {
          const { ctx, settled } = invocation();
          const response = yield* Effect.promise(() =>
            app.request(
              "/vault",
              { headers: { traceparent: traceparent(flags) } },
              env(token),
              ctx
            )
          );
          const text = yield* Effect.promise(() => response.text());
          yield* Effect.promise(() => settled());
          expect(text).toMatch(expected);
          expect(text.includes(PARENT_ID)).toBe(false);
        }
      })
  );

  it.live(
    "the vault exports its spans under the traceparent it was handed",
    () =>
      Effect.gen(function* () {
        const sent = captureFetch();
        const pending: Promise<unknown>[] = [];
        yield* Effect.void.pipe(
          Effect.withSpan("UserVault.serveRead", {
            attributes: { "teak.operation": "getCard", "card.content": "x" },
          }),
          inVaultTrace(
            traceparent("01"),
            { POSTHOG_PROJECT_TOKEN: "phc_test" },
            (promise) => pending.push(promise)
          )
        );
        yield* Effect.promise(() => Promise.all(pending));
        const [span] = exportedSpans(sent);
        expect(span).toMatchObject({
          name: "UserVault.serveRead",
          parentSpanId: PARENT_ID,
          traceId: TRACE_ID,
        });
        expect(span?.attributes.map((a) => a.key)).toEqual(["teak.operation"]);
        sent.length = 0;
        yield* Effect.void.pipe(
          Effect.withSpan("quiet"),
          inVaultTrace(undefined, { POSTHOG_PROJECT_TOKEN: "phc_test" }, () => {
            throw new Error("nothing to flush");
          }),
          inVaultTrace(traceparent("01"), {}, () => {
            throw new Error("nothing to flush");
          })
        );
        expect(sent).toHaveLength(0);
      })
  );
});

describe("the OTLP proxy", () => {
  const post = (
    body: BodyInit,
    contentType: string,
    token?: string,
    path = OTLP_TRACES_PATH
  ) => {
    const { ctx, settled } = invocation();
    return Effect.promise(() =>
      app
        .request(
          path,
          { method: "POST", body, headers: { "content-type": contentType } },
          env(token),
          ctx
        )
        .then((response) =>
          Effect.runPromise(
            Effect.gen(function* () {
              yield* Effect.promise(() => settled());
              return response;
            })
          )
        )
    );
  };

  it.live("passes OTLP JSON on to PostHog with the token", () =>
    Effect.gen(function* () {
      const sent = captureFetch();
      const response = yield* post(
        '{"resourceSpans":[]}',
        "application/json",
        "phc_test"
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      const posted = sent.filter((r) => r.url === POSTHOG_TRACES_URL);
      expect(posted).toHaveLength(1);
      expect(posted[0]?.body).toBe('{"resourceSpans":[]}');
      expect(posted[0]?.headers.get("authorization")).toBe("Bearer phc_test");
    })
  );

  it.live(
    "refuses other bodies and big ones, and drops spans without a token",
    () =>
      Effect.gen(function* () {
        const sent = captureFetch();
        expect((yield* post("x", "text/plain", "phc_test")).status).toBe(415);
        expect(
          (yield* post(
            new Uint8Array(OTLP_MAX_BODY_BYTES + 1),
            "application/x-protobuf",
            "phc_test"
          )).status
        ).toBe(413);
        expect((yield* post("{}", "application/json")).status).toBe(204);
        expect(sent.filter((r) => r.url === POSTHOG_TRACES_URL)).toHaveLength(
          0
        );
      })
  );

  it.live("passes metrics on to PostHog's metrics endpoint", () =>
    Effect.gen(function* () {
      const sent = captureFetch();
      const response = yield* post(
        '{"resourceMetrics":[]}',
        "application/json",
        "phc_test",
        OTLP_METRICS_PATH
      );
      expect(response.status).toBe(200);
      const posted = sent.filter((r) => r.url === POSTHOG_METRICS_URL);
      expect(posted).toHaveLength(1);
      expect(posted[0]?.body).toBe('{"resourceMetrics":[]}');
      expect(posted[0]?.headers.get("authorization")).toBe("Bearer phc_test");
      expect(sent.filter((r) => r.url === POSTHOG_TRACES_URL)).toHaveLength(0);
    })
  );
});
