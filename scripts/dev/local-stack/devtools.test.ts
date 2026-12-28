import { afterAll, describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import type { ServerWebSocket } from "bun";
import { Effect, Exit, Scope } from "effect";
import { devToolsOn, startDevToolsRelay } from "./devtools.ts";

const panelGot: string[] = [];
let panelSocket: ServerWebSocket<unknown> | undefined;
const panel = Bun.serve({
  port: 0,
  fetch: (request, server) =>
    server.upgrade(request) ? undefined : new Response("no", { status: 400 }),
  websocket: {
    open: (socket) => {
      panelSocket = socket;
    },
    message: (_socket, message) => {
      panelGot.push(String(message));
    },
  },
});
afterAll(() => panel.stop(true));

const eventually = Effect.fnUntraced(function* (check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) {
    yield* Effect.sleep("50 millis");
  }
  expect(check()).toBe(true);
});

describe("Effect DevTools relay", () => {
  test("on unless TEAK_DEVTOOLS=0", () => {
    expect(devToolsOn({})).toBe(true);
    expect(devToolsOn({ TEAK_DEVTOOLS: "1" })).toBe(true);
    expect(devToolsOn({ TEAK_DEVTOOLS: "0" })).toBe(false);
  });

  it.live("forwards sockets and posted spans to the panel, and back", () =>
    Effect.gen(function* () {
      const scope = Effect.runSync(Scope.make());
      const origin = yield* startDevToolsRelay(
        `ws://127.0.0.1:${panel.port}`
      ).pipe(Scope.provide(scope));
      yield* Effect.gen(function* () {
        yield* eventually(() => panelSocket !== undefined);
        const app = new WebSocket(origin.replace("http", "ws"));
        const appGot: string[] = [];
        app.onmessage = (event) => appGot.push(String(event.data));
        yield* Effect.promise(
          () =>
            new Promise((resolve) => {
              app.onopen = resolve;
            })
        );
        app.send('{"_tag":"Ping"}\n');
        yield* eventually(() => panelGot.includes('{"_tag":"Ping"}\n'));

        const posted = yield* Effect.promise(() =>
          fetch(`${origin}/spans`, {
            method: "POST",
            body: '{"_tag":"Span"}\n',
          })
        );
        expect(posted.status).toBe(204);
        yield* eventually(() => panelGot.includes('{"_tag":"Span"}\n'));

        panelSocket?.send('{"_tag":"MetricsRequest"}\n');
        yield* eventually(() => appGot.includes('{"_tag":"MetricsRequest"}\n'));
        app.close();
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* Scope.close(scope, Exit.void);
          })
        )
      );
    })
  );

  it.live("without the panel, spans are dropped and nothing fails", () =>
    Effect.gen(function* () {
      const scope = Effect.runSync(Scope.make());
      const origin = yield* startDevToolsRelay("ws://127.0.0.1:9").pipe(
        Scope.provide(scope)
      );
      yield* Effect.gen(function* () {
        const posted = yield* Effect.promise(() =>
          fetch(`${origin}/spans`, {
            method: "POST",
            body: '{"_tag":"Span"}\n',
          })
        );
        expect(posted.status).toBe(204);
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* Scope.close(scope, Exit.void);
          })
        )
      );
    })
  );
});
