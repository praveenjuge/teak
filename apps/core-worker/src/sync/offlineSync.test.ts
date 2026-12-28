import { Database } from "bun:sqlite";
import {
  deviceJournal,
  journalWrite,
  newSyncIdentity,
  syncOnce,
} from "@teak/api/syncClient";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Layer, Queue } from "effect";
import { EventJournal } from "effect/eventlog";
import { Socket } from "effect/socket";
import type { Env } from "../backend/env";
import { respond, v1Json } from "../backend/reads/v1/envelope";
import { fakeState } from "../backend/test/storage";
import { vaultLayer } from "../backend/vault/vaultStorage";
import { type ApplyWrite, syncServerLayer } from "./vaultSync";

// A device's journal synced to the vault's end over sockets the test can cut:
// the app's `syncOnce` against the vault's `syncServerLayer`.

type Listener = (event: Socket.WebSocketEvent) => void;

/** One end of a socket pair; closing either end closes both. */
class Wire implements Socket.WebSocketLike {
  peer: Wire | undefined;
  readyState = 1;
  private readonly listeners = new Map<string, Set<Listener>>();
  /** What arrived before anything listened. */
  private readonly waiting: Socket.WebSocketEvent[] = [];

  addEventListener(type: string, listener: Listener) {
    const held = this.listeners.get(type) ?? new Set();
    this.listeners.set(type, held.add(listener));
    if (type === "message") {
      for (const event of this.waiting.splice(0)) {
        listener(event);
      }
    }
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string | Uint8Array<ArrayBuffer>) {
    if (this.readyState === 1) {
      queueMicrotask(() => this.peer?.emit("message", { data }));
    }
  }

  close() {
    for (const end of [this, this.peer]) {
      if (end?.readyState === 1) {
        end.readyState = 3;
        queueMicrotask(() => end.emit("close", { code: 1006 }));
      }
    }
  }

  private emit(type: string, event: Socket.WebSocketEvent) {
    const listeners = [...(this.listeners.get(type) ?? [])];
    if (type === "message" && listeners.length === 0) {
      this.waiting.push(event);
    }
    for (const listener of listeners) {
      listener(event);
    }
  }
}

const SAVES = 15;

/** Saves `SAVES` notes on a device, then runs `sync` until all are sent. */
const syncingNotes = Effect.fnUntraced(function* (options: {
  readonly apply: ApplyWrite<never>;
  readonly onSocket?: (socket: Wire, count: number) => Effect.Effect<void>;
}) {
  const sockets = yield* Queue.unbounded<Socket.Socket>();
  yield* Layer.build(
    syncServerLayer({
      apply: options.apply,
      caller: Effect.succeed({ cardSource: "web", teakUserId: "u1" }),
      sockets,
    }).pipe(
      Layer.provide(
        vaultLayer(
          fakeState(new Database(":memory:"))
            .state as unknown as DurableObjectState,
          {} as Env
        )
      )
    )
  );
  let opened = 0;
  const dial = Layer.succeed(Socket.WebSocketConstructor)(() => {
    const [client, server] = [new Wire(), new Wire()];
    client.peer = server;
    server.peer = client;
    Queue.offerUnsafe(
      sockets,
      Effect.runSync(
        Socket.fromWebSocket(Effect.succeed(server), {
          disableReconnects: true,
        })
      )
    );
    opened += 1;
    Effect.runFork(options.onSocket?.(client, opened) ?? Effect.void);
    return client;
  });
  const identity = yield* newSyncIdentity;
  return yield* Effect.gen(function* () {
    for (let note = 1; note <= SAVES; note++) {
      yield* journalWrite({
        event: "CardSaved",
        payload: { saveId: `s${note}`, card: { content: `note ${note}` } },
      });
    }
    let attempts = 1;
    while (
      !(yield* syncOnce({
        apiBase: "http://teak.test/api",
        timeout: "2 seconds",
        token: Effect.succeed("token"),
      }))
    ) {
      attempts += 1;
      if (attempts > 5) {
        return yield* Effect.die(new Error("Never finished syncing"));
      }
    }
    return attempts;
  }).pipe(
    Effect.provide(
      Layer.merge(
        deviceJournal({ identity, journal: EventJournal.layerMemory }),
        dial
      )
    )
  );
});

const everyNote = Array.from({ length: SAVES }, (_, i) => `note ${i + 1}`);

const contentOf = (body: unknown): string =>
  (body as { content: string }).content;

describe("offline saves reaching the vault", () => {
  it.live("arrive when the connection drops again while they sync", () =>
    Effect.gen(function* () {
      const saved: string[] = [];
      yield* syncingNotes({
        apply: ({ input }) =>
          Effect.gen(function* () {
            yield* Effect.sleep("30 millis");
            const content = contentOf(input.body);
            // The write's idempotency key makes a repeat answer as the first.
            if (!saved.includes(content)) {
              saved.push(content);
            }
            return respond(v1Json(200, {}));
          }),
        onSocket: (socket, count) =>
          count > 2
            ? Effect.void
            : Effect.andThen(
                Effect.sleep("150 millis"),
                Effect.sync(() => socket.close())
              ),
      });
      expect(saved).toEqual(everyNote);
    }).pipe(Effect.scoped)
  );

  it.live("are sent again when the vault answers that it can't yet", () =>
    Effect.gen(function* () {
      const answers = [
        respond(v1Json(500, { code: "INTERNAL", error: "Failed" })),
        respond(v1Json(409, { code: "IN_PROGRESS", error: "Running" })),
      ];
      const saved: string[] = [];
      yield* syncingNotes({
        apply: ({ input }) =>
          Effect.sync(() => {
            const content = contentOf(input.body);
            if (content === "note 7") {
              const answer = answers.shift();
              if (answer) {
                return answer;
              }
            }
            if (!saved.includes(content)) {
              saved.push(content);
            }
            return respond(v1Json(200, {}));
          }),
      });
      expect(saved).toEqual(everyNote);
    }).pipe(Effect.scoped)
  );

  it.live("finish a save already running when the connection drops", () =>
    Effect.gen(function* () {
      let started = 0;
      let finished = 0;
      yield* syncingNotes({
        apply: () =>
          Effect.gen(function* () {
            started += 1;
            yield* Effect.sleep("40 millis");
            finished += 1;
            return respond(v1Json(200, {}));
          }),
        onSocket: (socket, count) =>
          count > 1
            ? Effect.void
            : Effect.andThen(
                Effect.sleep("100 millis"),
                Effect.sync(() => socket.close())
              ),
      });
      expect(started).toBeGreaterThan(SAVES - 1);
      expect(finished).toBe(started);
    }).pipe(Effect.scoped)
  );
});
