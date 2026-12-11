import { afterAll, describe, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { Effect, Exit, Scope } from "effect";
import { devToolsOn, startDevToolsRelay } from "./devtools.ts";

/** A stand-in for the DevTools panel: records what it gets, can talk back. */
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

const eventually = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) {
    await Bun.sleep(50);
  }
  expect(check()).toBe(true);
};

describe("Effect DevTools relay", () => {
  test("on unless TEAK_DEVTOOLS=0", () => {
    expect(devToolsOn({})).toBe(true);
    expect(devToolsOn({ TEAK_DEVTOOLS: "1" })).toBe(true);
    expect(devToolsOn({ TEAK_DEVTOOLS: "0" })).toBe(false);
  });

  test("forwards sockets and posted spans to the panel, and back", async () => {
    const scope = Effect.runSync(Scope.make());
    const origin = await Effect.runPromise(
      startDevToolsRelay(`ws://127.0.0.1:${panel.port}`).pipe(
        Scope.provide(scope)
      )
    );
    try {
      await eventually(() => panelSocket !== undefined);
      const app = new WebSocket(origin.replace("http", "ws"));
      const appGot: string[] = [];
      app.onmessage = (event) => appGot.push(String(event.data));
      await new Promise((resolve) => {
        app.onopen = resolve;
      });
      app.send('{"_tag":"Ping"}\n');
      await eventually(() => panelGot.includes('{"_tag":"Ping"}\n'));

      const posted = await fetch(`${origin}/spans`, {
        method: "POST",
        body: '{"_tag":"Span"}\n',
      });
      expect(posted.status).toBe(204);
      await eventually(() => panelGot.includes('{"_tag":"Span"}\n'));

      panelSocket?.send('{"_tag":"MetricsRequest"}\n');
      await eventually(() => appGot.includes('{"_tag":"MetricsRequest"}\n'));
      app.close();
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  });

  test("without the panel, spans are dropped and nothing fails", async () => {
    const scope = Effect.runSync(Scope.make());
    const origin = await Effect.runPromise(
      startDevToolsRelay("ws://127.0.0.1:9").pipe(Scope.provide(scope))
    );
    try {
      const posted = await fetch(`${origin}/spans`, {
        method: "POST",
        body: '{"_tag":"Span"}\n',
      });
      expect(posted.status).toBe(204);
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  });
});
