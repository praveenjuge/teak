import { mock } from "bun:test";
import {
  afterEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import {
  Effect,
  ErrorReporter,
  Layer,
  ManagedRuntime,
  Option,
  Redacted,
  Tracer,
} from "effect";
import {
  readSecret,
  readSetting,
  readText,
  settings,
  TeakConfig,
} from "./config";
import { reportError, withReportAttributes } from "./errorReporting";
import { log, loggerLayer } from "./logging";
import { observabilityLayer } from "./observability";
import {
  makeCloudflareTracer,
  sampleRun,
  TraceEveryRun,
  tracerLayer,
} from "./tracing";

const originalConsole = { ...console };
const originalFetch = globalThis.fetch;
afterEach(() => {
  Object.assign(console, originalConsole);
  globalThis.fetch = originalFetch;
});

const captureConsole = () => {
  const lines: { level: string; record: Record<string, unknown> }[] = [];
  for (const level of ["log", "warn", "error", "debug"] as const) {
    console[level] = (record: Record<string, unknown>) => {
      lines.push({ level, record });
    };
  }
  return lines;
};

describe("TeakConfig", () => {
  it.live("reads flags, lists and secrets from env", () =>
    Effect.gen(function* () {
      const env = {
        AI_PAUSED: " TRUE ",
        BUCKET: { binding: true },
        POSTHOG_INTERNAL_ACCOUNTS: "A@x.com, b@x.com,",
        POSTHOG_PROJECT_TOKEN: "phc_test",
        SIGNUPS_PAUSED: "no",
        WORKOS_API_KEY: "",
      };
      const config = yield* TeakConfig.use(Effect.succeed).pipe(
        Effect.provide(TeakConfig.layerFromEnv(env))
      );
      expect(config.aiPaused).toBe(true);
      expect(config.signupsPaused).toBe(false);
      expect(config.billingDisabled).toBe(false);
      expect(config.posthogInternalAccounts).toEqual(["a@x.com", "b@x.com"]);
      expect(Option.map(config.posthogProjectToken, Redacted.value)).toEqual(
        Option.some("phc_test")
      );
      // An empty secret is unset.
      expect(Option.isNone(config.workosApiKey)).toBe(true);
      // A secret never prints.
      expect(String(Option.getOrThrow(config.posthogProjectToken))).toBe(
        "<redacted>"
      );
    })
  );

  it("readSetting reads one setting off Effect", () => {
    expect(readSetting({ AI_PAUSED: "true" }, settings.aiPaused)).toBe(true);
    expect(readSetting({}, settings.aiPaused)).toBe(false);
    expect(readSecret({ WORKOS_API_KEY: "sk" }, settings.workosApiKey)).toBe(
      "sk"
    );
    expect(readSecret({ WORKOS_API_KEY: "" }, settings.workosApiKey)).toBe(
      undefined
    );
    expect(readText({}, settings.filesBase)).toBe(undefined);
  });
});

describe("Workers logger", () => {
  it.live("writes one structured record per line at its level", () =>
    Effect.gen(function* () {
      const lines = captureConsole();
      yield* Effect.logWarning("vector delete failed", { cardId: "c1" }).pipe(
        Effect.annotateLogs({ userId: "u1" }),
        Effect.provide(loggerLayer)
      );
      expect(lines).toEqual([
        {
          level: "warn",
          record: {
            cardId: "c1",
            level: "warn",
            message: "vector delete failed",
            userId: "u1",
          },
        },
      ]);
    })
  );

  it("log.* writes the same records off Effect, errors as fields", () => {
    const lines = captureConsole();
    log.error("[backup] failed", { error: new Error("r2 down"), vault: "v" });
    expect(lines[0]?.level).toBe("error");
    expect(lines[0]?.record).toMatchObject({
      error: { message: "r2 down", name: "Error" },
      level: "error",
      message: "[backup] failed",
      vault: "v",
    });
  });

  it.live("a failed Effect's cause is logged", () =>
    Effect.gen(function* () {
      const lines = captureConsole();
      yield* Effect.logError("op failed", { op: "x" }).pipe(
        Effect.provide(loggerLayer)
      );
      yield* Effect.fail(new Error("boom")).pipe(
        Effect.tapCause((cause) => Effect.logError("failed", cause)),
        Effect.ignore,
        Effect.provide(loggerLayer)
      );
      expect(lines[1]?.record.failure).toContain("boom");
    })
  );
});

interface FakeSpan {
  attributes: Record<string, unknown>;
  ended: boolean;
  exceptions: unknown[];
  name: string;
  parent: FakeSpan | undefined;
  status: unknown;
}

const fakeTracing = () => {
  const spans: FakeSpan[] = [];
  let active: FakeSpan | undefined;
  const wrap = (span: FakeSpan) => ({
    end: () => {
      span.ended = true;
    },
    raw: span,
    recordException: (exception: unknown) => {
      span.exceptions.push(exception);
    },
    setAttribute(key: string, value: unknown) {
      span.attributes[key] = value;
      return this;
    },
    setStatus(status: unknown) {
      span.status = status;
      return this;
    },
    spanContext: () => ({
      spanId: `span${spans.indexOf(span)}`.padEnd(16, "0"),
      traceFlags: 1,
      traceId: "t".repeat(32),
    }),
  });
  const api = {
    startSpan: (name: string) => {
      const span: FakeSpan = {
        attributes: {},
        ended: false,
        exceptions: [],
        name,
        parent: active,
        status: undefined,
      };
      spans.push(span);
      return wrap(span) as unknown as Span;
    },
    withActiveSpan: <T>(span: Span, run: () => T): T => {
      const previous = active;
      active = (span as unknown as { raw: FakeSpan }).raw;
      try {
        return run();
      } finally {
        active = previous;
      }
    },
  };
  // What a runtime call (fetch, R2) made inside a step would nest under.
  const runtimeCall = () =>
    Effect.sync(() => {
      spans.push({
        attributes: {},
        ended: true,
        exceptions: [],
        name: "runtime-call",
        parent: active,
        status: undefined,
      });
    });
  return { api, runtimeCall, spans };
};

describe("Cloudflare tracer", () => {
  it.live(
    "Effect spans become nested Workers spans with attributes and status",
    () =>
      Effect.gen(function* () {
        const { api, runtimeCall, spans } = fakeTracing();
        const program = runtimeCall().pipe(
          Effect.withSpan("child", { attributes: { "card.id": "c1" } }),
          Effect.andThen(Effect.fail(new Error("nope"))),
          Effect.withSpan("parent"),
          Effect.ignore
        );
        yield* program.pipe(
          Effect.provide(
            Layer.succeed(Tracer.Tracer, makeCloudflareTracer(api))
          )
        );
        const byName = Object.fromEntries(
          spans.map((span) => [span.name, span])
        );
        expect(byName.child?.parent?.name).toBe("parent");
        expect(byName["runtime-call"]?.parent?.name).toBe("child");
        expect(byName.child?.attributes).toEqual({ "card.id": "c1" });
        expect(byName.child?.status).toEqual({ code: "ok" });
        expect(byName.parent?.status).toEqual({
          code: "error",
          message: "nope",
        });
        expect(byName.parent?.exceptions).toMatchObject([{ message: "nope" }]);
        expect(spans.every((span) => span.ended)).toBe(true);
      })
  );

  it.live("a span the runtime refuses doesn't hold its run up", () =>
    Effect.gen(function* () {
      const { api } = fakeTracing();
      let refusals = 0;
      // Without an end to the refusals, a run that repeats its step would hang
      // this test instead of failing it.
      const refusing: typeof api = {
        ...api,
        withActiveSpan: (span, run) => {
          refusals += 1;
          if (refusals <= 1000) {
            throw new Error("internal error");
          }
          return api.withActiveSpan(span, run);
        },
      };
      const answer = yield* Effect.succeed("answer").pipe(
        Effect.tap(() => Effect.sleep(1)),
        Effect.withSpan("refused"),
        Effect.provide(
          Layer.succeed(Tracer.Tracer, makeCloudflareTracer(refusing))
        )
      );
      expect(answer).toBe("answer");
      expect(refusals).toBe(1);
    })
  );
});

describe("trace sampling", () => {
  const traced = Effect.fn("traced")(function* () {
    yield* Effect.logInfo("inside");
    return yield* Effect.currentSpan;
  });

  it.live(
    "a sampled run's spans reach the runtime; an unsampled run's don't",
    () =>
      Effect.gen(function* () {
        const sampled = fakeTracing();
        const lines = captureConsole();
        const span = yield* traced().pipe(
          Effect.provide(
            Layer.merge(
              loggerLayer,
              tracerLayer(sampled.api, 0.05, Effect.succeed(0.01))
            )
          )
        );
        expect(sampled.spans.map((s) => s.name)).toEqual(["traced"]);
        expect(lines[0]?.record.trace_id).toBe(span.traceId);

        const unsampled = fakeTracing();
        lines.length = 0;
        yield* traced().pipe(
          Effect.provide(
            Layer.merge(
              loggerLayer,
              tracerLayer(unsampled.api, 0.05, Effect.succeed(0.5))
            )
          )
        );
        expect(unsampled.spans).toEqual([]);
        expect(lines[0]?.record.message).toBe("inside");
        expect(lines[0]?.record).not.toHaveProperty("trace_id");
      })
  );

  it.live("a run given two choices follows the inner one whole", () =>
    Effect.gen(function* () {
      const inner = fakeTracing();
      const outer = fakeTracing();
      yield* traced().pipe(
        Effect.provide(tracerLayer(inner.api, 1)),
        Effect.provide(tracerLayer(outer.api, 0))
      );
      expect(inner.spans.map((s) => s.name)).toEqual(["traced"]);

      const skipped = fakeTracing();
      const kept = fakeTracing();
      yield* traced().pipe(
        Effect.provide(tracerLayer(skipped.api, 0)),
        Effect.provide(tracerLayer(kept.api, 1))
      );
      expect([...skipped.spans, ...kept.spans]).toEqual([]);
    })
  );
});

describe("trace sampling in a long-lived runtime", () => {
  const call = Effect.fn("call")(function* () {
    yield* Effect.void;
  });

  it.live("each call through one runtime draws on its own", () =>
    Effect.gen(function* () {
      const { api, spans } = fakeTracing();
      const runtime = ManagedRuntime.make(tracerLayer(api, 1));
      yield* Effect.promise(() =>
        runtime.runPromise(call().pipe(sampleRun(Effect.succeed(0.01))))
      );
      yield* Effect.promise(() =>
        runtime.runPromise(call().pipe(sampleRun(Effect.succeed(0.5))))
      );
      expect(
        runtime.runSync(call().pipe(sampleRun(Effect.succeed(0.5))))
      ).toBeUndefined();
      yield* Effect.promise(() =>
        runtime.runPromise(call().pipe(sampleRun(Effect.succeed(0.01))))
      );
      expect(spans.map((span) => span.name)).toEqual(["call", "call"]);
      yield* Effect.promise(() => runtime.dispose());
    })
  );

  it.live("with every run traced (bun run dev), each call is", () =>
    Effect.gen(function* () {
      const { api, spans } = fakeTracing();
      const runtime = ManagedRuntime.make(
        Layer.merge(tracerLayer(api, 1), Layer.succeed(TraceEveryRun, true))
      );
      yield* Effect.promise(() =>
        runtime.runPromise(call().pipe(sampleRun(Effect.succeed(0.5))))
      );
      expect(spans.map((span) => span.name)).toEqual(["call"]);
      yield* Effect.promise(() => runtime.dispose());
    })
  );
});

describe("Effect DevTools in bun run dev", () => {
  it.live(
    "with TEAK_DEVTOOLS_URL, a run's spans go to the relay when it ends",
    () =>
      Effect.gen(function* () {
        const posted: { url: string; body: string }[] = [];
        globalThis.fetch = mock(
          (input: RequestInfo | URL, init?: RequestInit) => {
            const request = new Request(input, init);
            return request.text().then((body) => {
              posted.push({ url: request.url, body });
              return new Response(null, { status: 204 });
            });
          }
        ) as unknown as typeof fetch;
        const waits: Promise<unknown>[] = [];
        const run = (env: object) =>
          Effect.void.pipe(
            Effect.withSpan("route"),
            Effect.provide(
              observabilityLayer(env, (promise) => waits.push(promise))
            )
          );
        yield* run({});
        expect(waits).toHaveLength(0);
        yield* run({ TEAK_DEVTOOLS_URL: "http://127.0.0.1:4999" });
        yield* Effect.promise(() => Promise.all(waits));
        expect(posted.map((post) => post.url)).toEqual([
          "http://127.0.0.1:4999/spans",
        ]);
        expect(
          posted[0]?.body
            .trimEnd()
            .split("\n")
            .map((line) => JSON.parse(line).name)
        ).toEqual(["route", "route"]);
      })
  );
});

describe("PostHog error reporter", () => {
  const capturePostHog = () => {
    const sent: Record<string, unknown>[] = [];
    globalThis.fetch = mock((_url: string, init: RequestInit) => {
      sent.push(...JSON.parse(String(init.body)).batch);
      return Promise.resolve(Response.json({ status: 1 }));
    }) as unknown as typeof fetch;
    return sent;
  };
  // A test fixture value, not a real token.
  const env = { POSTHOG_PROJECT_TOKEN: "phc_test" };

  it.live(
    "an Effect boundary reports failures with annotations and attributes",
    () =>
      Effect.gen(function* () {
        const sent = capturePostHog();
        const pending: Promise<unknown>[] = [];
        yield* Effect.fail(
          withReportAttributes(new Error("vault down"), { "files.op": "x" })
        ).pipe(
          Effect.withErrorReporting,
          Effect.annotateLogs({ "card.id": "c1" }),
          Effect.ignore,
          Effect.provide(
            observabilityLayer(env, (promise) => pending.push(promise))
          )
        );
        yield* Effect.promise(() => Promise.all(pending));
        expect(sent).toMatchObject([
          {
            event: "$exception",
            properties: {
              $lib: "teak-files-worker",
              "card.id": "c1",
              "files.op": "x",
              surface: "files-worker",
            },
          },
        ]);
      })
  );

  it.live("ignored errors and missing tokens send nothing", () =>
    Effect.gen(function* () {
      const sent = capturePostHog();
      const quiet = Object.assign(new Error("expected"), {
        [ErrorReporter.ignore]: true,
      });
      yield* Effect.promise(() => reportError(env, quiet, {}));
      yield* Effect.promise(() => reportError({}, new Error("no token"), {}));
      expect(sent).toEqual([]);
    })
  );

  it.live("reportError resolves after the send", () =>
    Effect.gen(function* () {
      const sent = capturePostHog();
      yield* Effect.promise(() =>
        reportError(env, "plain string", { task: "sweep" })
      );
      expect(sent).toMatchObject([
        { event: "$exception", properties: { task: "sweep" } },
      ]);
    })
  );
});
