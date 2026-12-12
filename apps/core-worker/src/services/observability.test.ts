import { afterEach, describe, expect, mock, test } from "bun:test";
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
  test("reads flags, lists and secrets from env", () => {
    const env = {
      AI_PAUSED: " TRUE ",
      BUCKET: { binding: true },
      POSTHOG_INTERNAL_ACCOUNTS: "A@x.com, b@x.com,",
      POSTHOG_PROJECT_TOKEN: "phc_test",
      SIGNUPS_PAUSED: "no",
      WORKOS_API_KEY: "",
    };
    const config = Effect.runSync(
      TeakConfig.use(Effect.succeed).pipe(
        Effect.provide(TeakConfig.layerFromEnv(env))
      )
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
  });

  test("readSetting reads one setting off Effect", () => {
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
  test("writes one structured record per line at its level", () => {
    const lines = captureConsole();
    Effect.runSync(
      Effect.logWarning("vector delete failed", { cardId: "c1" }).pipe(
        Effect.annotateLogs({ userId: "u1" }),
        Effect.provide(loggerLayer)
      )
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
  });

  test("log.* writes the same records off Effect, errors as fields", () => {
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

  test("a failed Effect's cause is logged", () => {
    const lines = captureConsole();
    Effect.runSync(
      Effect.logError("op failed", { op: "x" }).pipe(
        Effect.provide(loggerLayer)
      )
    );
    Effect.runSync(
      Effect.fail(new Error("boom")).pipe(
        Effect.tapCause((cause) => Effect.logError("failed", cause)),
        Effect.ignore,
        Effect.provide(loggerLayer)
      )
    );
    expect(lines[1]?.record.failure).toContain("boom");
  });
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
  test("Effect spans become nested Workers spans with attributes and status", async () => {
    const { api, runtimeCall, spans } = fakeTracing();
    const program = runtimeCall().pipe(
      Effect.withSpan("child", { attributes: { "card.id": "c1" } }),
      Effect.andThen(Effect.fail(new Error("nope"))),
      Effect.withSpan("parent"),
      Effect.ignore
    );
    await Effect.runPromise(
      program.pipe(
        Effect.provide(Layer.succeed(Tracer.Tracer, makeCloudflareTracer(api)))
      )
    );
    const byName = Object.fromEntries(spans.map((span) => [span.name, span]));
    expect(byName.child?.parent?.name).toBe("parent");
    expect(byName["runtime-call"]?.parent?.name).toBe("child");
    expect(byName.child?.attributes).toEqual({ "card.id": "c1" });
    expect(byName.child?.status).toEqual({ code: "ok" });
    expect(byName.parent?.status).toEqual({ code: "error", message: "nope" });
    expect(byName.parent?.exceptions).toMatchObject([{ message: "nope" }]);
    expect(spans.every((span) => span.ended)).toBe(true);
  });
});

describe("trace sampling", () => {
  const traced = Effect.fn("traced")(function* () {
    yield* Effect.logInfo("inside");
    return yield* Effect.currentSpan;
  });

  test("a sampled run's spans reach the runtime; an unsampled run's don't", async () => {
    const sampled = fakeTracing();
    const lines = captureConsole();
    const span = await Effect.runPromise(
      traced().pipe(
        Effect.provide(
          Layer.merge(
            loggerLayer,
            tracerLayer(sampled.api, 0.05, () => 0.01)
          )
        )
      )
    );
    expect(sampled.spans.map((s) => s.name)).toEqual(["traced"]);
    expect(lines[0]?.record.trace_id).toBe(span.traceId);

    const unsampled = fakeTracing();
    lines.length = 0;
    await Effect.runPromise(
      traced().pipe(
        Effect.provide(
          Layer.merge(
            loggerLayer,
            tracerLayer(unsampled.api, 0.05, () => 0.5)
          )
        )
      )
    );
    expect(unsampled.spans).toEqual([]);
    expect(lines[0]?.record.message).toBe("inside");
    expect(lines[0]?.record).not.toHaveProperty("trace_id");
  });

  test("a run given two choices follows the inner one whole", async () => {
    const inner = fakeTracing();
    const outer = fakeTracing();
    await Effect.runPromise(
      traced().pipe(
        Effect.provide(tracerLayer(inner.api, 1)),
        Effect.provide(tracerLayer(outer.api, 0))
      )
    );
    expect(inner.spans.map((s) => s.name)).toEqual(["traced"]);

    const skipped = fakeTracing();
    const kept = fakeTracing();
    await Effect.runPromise(
      traced().pipe(
        Effect.provide(tracerLayer(skipped.api, 0)),
        Effect.provide(tracerLayer(kept.api, 1))
      )
    );
    expect([...skipped.spans, ...kept.spans]).toEqual([]);
  });
});

describe("trace sampling in a long-lived runtime", () => {
  const call = Effect.fn("call")(function* () {
    yield* Effect.void;
  });

  test("each call through one runtime draws on its own", async () => {
    const { api, spans } = fakeTracing();
    const runtime = ManagedRuntime.make(tracerLayer(api, 1));
    await runtime.runPromise(call().pipe(sampleRun(() => 0.01)));
    await runtime.runPromise(call().pipe(sampleRun(() => 0.5)));
    expect(runtime.runSync(call().pipe(sampleRun(() => 0.5)))).toBeUndefined();
    await runtime.runPromise(call().pipe(sampleRun(() => 0.01)));
    expect(spans.map((span) => span.name)).toEqual(["call", "call"]);
    await runtime.dispose();
  });

  test("with every run traced (bun run dev), each call is", async () => {
    const { api, spans } = fakeTracing();
    const runtime = ManagedRuntime.make(
      Layer.merge(tracerLayer(api, 1), Layer.succeed(TraceEveryRun, true))
    );
    await runtime.runPromise(call().pipe(sampleRun(() => 0.5)));
    expect(spans.map((span) => span.name)).toEqual(["call"]);
    await runtime.dispose();
  });
});

describe("Effect DevTools in bun run dev", () => {
  test("with TEAK_DEVTOOLS_URL, a run's spans go to the relay when it ends", async () => {
    const posted: { url: string; body: string }[] = [];
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      return request.text().then((body) => {
        posted.push({ url: request.url, body });
        return new Response(null, { status: 204 });
      });
    }) as unknown as typeof fetch;
    const waits: Promise<unknown>[] = [];
    const run = (env: object) =>
      Effect.runPromise(
        Effect.void.pipe(
          Effect.withSpan("route"),
          Effect.provide(
            observabilityLayer(env, (promise) => waits.push(promise))
          )
        )
      );
    await run({});
    expect(waits).toHaveLength(0);
    await run({ TEAK_DEVTOOLS_URL: "http://127.0.0.1:4999" });
    await Promise.all(waits);
    expect(posted.map((post) => post.url)).toEqual([
      "http://127.0.0.1:4999/spans",
    ]);
    expect(
      posted[0]?.body
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line).name)
    ).toEqual(["route", "route"]);
  });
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
  // nosemgrep: codacy.yaml.security.hard-coded-tokens
  const env = { POSTHOG_PROJECT_TOKEN: "phc_test" };

  test("an Effect boundary reports failures with annotations and attributes", async () => {
    const sent = capturePostHog();
    const pending: Promise<unknown>[] = [];
    await Effect.runPromise(
      Effect.fail(
        withReportAttributes(new Error("vault down"), { "files.op": "x" })
      ).pipe(
        Effect.withErrorReporting,
        Effect.annotateLogs({ "card.id": "c1" }),
        Effect.ignore,
        Effect.provide(
          observabilityLayer(env, (promise) => pending.push(promise))
        )
      )
    );
    await Promise.all(pending);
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
  });

  test("ignored errors and missing tokens send nothing", async () => {
    const sent = capturePostHog();
    const quiet = Object.assign(new Error("expected"), {
      [ErrorReporter.ignore]: true,
    });
    await reportError(env, quiet, {});
    await reportError({}, new Error("no token"), {});
    expect(sent).toEqual([]);
  });

  test("reportError resolves after the send", async () => {
    const sent = capturePostHog();
    await reportError(env, "plain string", { task: "sweep" });
    expect(sent).toMatchObject([
      { event: "$exception", properties: { task: "sweep" } },
    ]);
  });
});
