/**
 * The Effect DevTools relay `bun run dev` runs (TEAK_DEVTOOLS=0 turns it
 * off). The web app and the dev scripts stream their spans to it over a
 * WebSocket, and the Core Worker posts each run's spans to `/spans`
 * (`@teak/api/devtools`). It forwards them to the Effect DevTools panel (the
 * Effect VS Code extension, ws://localhost:34437) while the panel is open,
 * and drops them otherwise, so a dev session without the panel keeps
 * nothing and logs nothing. It connects to the panel again every two seconds
 * while dev runs, so the panel can open at any time.
 */
import { BunHttpServer } from "@effect/platform-bun";
import { DEVTOOLS_SPANS_PATH } from "@teak/api/devtools";
import { Effect, Schedule, type Scope } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { Socket } from "effect/socket";

/** Where the Effect VS Code extension's DevTools panel listens. */
export const DEVTOOLS_PANEL = "ws://localhost:34437";

/** Whether `bun run dev` streams spans to Effect DevTools (on unless TEAK_DEVTOOLS=0). */
export const devToolsOn = (env: Record<string, string | undefined>) =>
  env.TEAK_DEVTOOLS !== "0";

type Frame = string | Uint8Array;

const decoder = new TextDecoder();
const text = (frame: Frame) =>
  typeof frame === "string" ? frame : decoder.decode(frame);

/**
 * Starts the relay on a free local port for the rest of the scope and
 * answers its origin (`http://127.0.0.1:<port>`).
 */
export const startDevToolsRelay = Effect.fn("startDevToolsRelay")(function* (
  panel: string = DEVTOOLS_PANEL
) {
  /** The open panel's writer, while there is one. */
  let toPanel: Socket.Writer | undefined;
  const clients = new Set<Socket.Writer>();

  const forward = (frames: readonly Frame[]) =>
    toPanel === undefined
      ? Effect.void
      : Effect.forEach(frames, (frame) =>
          (toPanel as Socket.Writer).write(text(frame))
        ).pipe(Effect.ignore);

  // The panel: connect, pass what it sends (metrics requests, pongs) to
  // every client, and connect again once it closes or isn't there.
  const connectToPanel = Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(panel, {
      openTimeout: "2 seconds",
    });
    const reader = yield* socket.reader;
    const writer = yield* socket.writer;
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        toPanel = writer;
      }),
      () =>
        Effect.sync(() => {
          toPanel = undefined;
        })
    );
    return yield* reader.pull.pipe(
      Effect.flatMap((frames) =>
        Effect.forEach(clients, (client) =>
          client.writeAll(frames).pipe(Effect.ignore)
        )
      ),
      Effect.forever
    );
  }).pipe(
    Effect.scoped,
    Effect.ignore,
    Effect.repeat(Schedule.spaced("2 seconds")),
    Effect.provide(Socket.layerWebSocketConstructorGlobal)
  );
  yield* Effect.forkScoped(connectToPanel);

  // One app's connection: everything it sends goes to the panel.
  const client = Effect.fn("devToolsRelay.client")(function* (
    socket: Socket.Socket
  ) {
    const reader = yield* socket.reader;
    const writer = yield* socket.writer;
    yield* Effect.acquireRelease(
      Effect.sync(() => clients.add(writer)),
      () => Effect.sync(() => clients.delete(writer))
    );
    return yield* reader.pull.pipe(Effect.flatMap(forward), Effect.forever);
  }, Effect.scoped);

  const app = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.method === "POST" && request.url === DEVTOOLS_SPANS_PATH) {
      yield* forward([yield* request.text]);
      return HttpServerResponse.empty({ status: 204 });
    }
    yield* client(yield* request.upgrade).pipe(Effect.ignore);
    return HttpServerResponse.empty();
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(HttpServerResponse.empty({ status: 400 }))
    )
  );

  const server = yield* BunHttpServer.make({ hostname: "127.0.0.1", port: 0 });
  yield* server.serve(app);
  const address = server.address;
  if (address._tag === "UnixPathAddress") {
    return yield* Effect.die(new Error("The DevTools relay has no TCP port."));
  }
  return `http://127.0.0.1:${address.port}`;
});

/** The relay for `bun run dev`, unless TEAK_DEVTOOLS=0: its origin, or undefined. */
export const devToolsRelay = (
  env: Record<string, string | undefined>
): Effect.Effect<string | undefined, never, Scope.Scope> =>
  devToolsOn(env)
    ? startDevToolsRelay().pipe(Effect.orElseSucceed(() => undefined))
    : Effect.succeed(undefined);
