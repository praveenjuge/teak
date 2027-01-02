import { afterAll, beforeAll, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Option } from "effect";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { followOfflineJournal } from "../offlineJournal";

/** A socket that opens nowhere: its sync would wait until it times out. */
class SilentSocket extends EventTarget {
  static tries = 0;
  readyState = 0;
  constructor() {
    super();
    SilentSocket.tries += 1;
  }
  close() {
    this.readyState = 3;
  }
  send() {}
}

const page = new EventTarget();
const connection = { onLine: true };
const values = {
  IDBKeyRange,
  WebSocket: SilentSocket,
  indexedDB: new IDBFactory(),
  navigator: connection,
  window: page,
};
const before = Object.keys(values).map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
);

beforeAll(() => {
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value,
      writable: true,
    });
  }
});

afterAll(() => {
  for (const [name, was] of before) {
    if (was) {
      Object.defineProperty(globalThis, name, was);
    } else {
      Reflect.deleteProperty(globalThis, name);
    }
  }
});

const kept = <A>(first: A) => {
  let value = Option.some(first);
  return {
    read: Effect.sync(() => value),
    write: (next: A) =>
      Effect.sync(() => {
        value = Option.some(next);
      }),
  } as never;
};

const turn = (onLine: boolean) => {
  connection.onLine = onLine;
  page.dispatchEvent(new Event(onLine ? "online" : "offline"));
};

const tried = (times: number) =>
  Effect.gen(function* () {
    for (let at = 0; at < 200 && SilentSocket.tries < times; at += 1) {
      yield* Effect.sleep(5);
    }
    expect(SilentSocket.tries).toBe(times);
  });

it.live("a sync the connection drops under starts over once it is back", () =>
  Effect.gen(function* () {
    yield* followOfflineJournal({
      apiBase: "https://api.test.example/api",
      identityKey: {
        ...(kept("") as object),
        read: Effect.succeedNone,
      } as never,
      onSync: () => Effect.void,
      open: () => () => undefined,
      token: Effect.succeed("token"),
      unsentKey: kept(true),
      userId: "user_1",
      waitingKey: kept(1),
    }).pipe(Effect.forkScoped);
    yield* tried(1);
    turn(false);
    yield* Effect.sleep(20);
    turn(true);
    yield* tried(2);
  }).pipe(Effect.scoped)
);
