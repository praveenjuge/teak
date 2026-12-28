import { afterAll, describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Layer, Tracer } from "effect";
import {
  devToolsBatch,
  devToolsNdjson,
  devToolsSocketUrl,
  devToolsSpansUrl,
} from "../src/devtools";

const received: string[] = [];
const relay = Bun.serve({
  port: 0,
  fetch: (request) =>
    request.text().then((body) => {
      received.push(`${request.method} ${new URL(request.url).pathname}`);
      received.push(body);
      return new Response(null, { status: 204 });
    }),
});
afterAll(() => relay.stop(true));

const origin = `http://127.0.0.1:${relay.port}`;

describe("Effect DevTools", () => {
  test("relay URLs", () => {
    expect(devToolsSpansUrl("http://127.0.0.1:9/")).toBe(
      "http://127.0.0.1:9/spans"
    );
    expect(devToolsSocketUrl("http://127.0.0.1:9")).toBe("ws://127.0.0.1:9");
  });

  it.live("a Worker run posts its spans to the relay when it ends", () =>
    Effect.gen(function* () {
      const waits: Promise<unknown>[] = [];
      const ended: string[] = [];
      // Stands in for the Worker's Cloudflare tracer, which still gets every span.
      const base = Layer.succeed(
        Tracer.Tracer,
        Tracer.make({
          span: (options) => {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (time, exit) => {
              ended.push(span.name);
              end(time, exit);
            };
            return span;
          },
        })
      );
      yield* Effect.void.pipe(
        Effect.withSpan("inner", { attributes: { "teak.n": 1 } }),
        Effect.withSpan("outer"),
        Effect.provide(
          devToolsBatch(origin, (promise) => waits.push(promise)).pipe(
            Layer.provide(base)
          )
        )
      );
      expect(waits).toHaveLength(1);
      yield* Effect.promise(() => Promise.all(waits));
      expect(ended).toEqual(["inner", "outer"]);
      expect(received[0]).toBe("POST /spans");
      const lines = (received[1] ?? "")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(
        lines.map((line) => [line._tag, line.name, line.status._tag])
      ).toEqual([
        ["Span", "outer", "Started"],
        ["Span", "inner", "Started"],
        ["Span", "inner", "Ended"],
        ["Span", "outer", "Ended"],
      ]);
      expect(lines[2].parent.value.spanId).toBe(lines[0].spanId);
      expect(lines[2].attributes).toEqual([["teak.n", 1]]);
    })
  );

  it.live("a run without spans posts nothing", () =>
    Effect.gen(function* () {
      const waits: Promise<unknown>[] = [];
      yield* Effect.void.pipe(
        Effect.provide(devToolsBatch(origin, (promise) => waits.push(promise)))
      );
      expect(waits).toHaveLength(0);
      expect(devToolsNdjson([])).toBe("");
    })
  );
});
