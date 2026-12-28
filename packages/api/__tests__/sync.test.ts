import { describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Layer } from "effect";
import { EventJournal } from "effect/eventlog";
import { Socket } from "effect/socket";
import { PUBLIC_API_OPERATIONS } from "../src/contract";
import { type SyncEvent, syncUrl, syncWriteOf } from "../src/sync";
import {
  deviceJournal,
  journalWrite,
  newSyncIdentity,
  syncOnce,
} from "../src/syncClient";

const events: SyncEvent[] = [
  { event: "CardSaved", payload: { saveId: "s1", card: { content: "hi" } } },
  { event: "CardEdited", payload: { cardId: "c 1", changes: { notes: "n" } } },
  { event: "CardFavoriteSet", payload: { cardId: "c1", isFavorited: true } },
  { event: "CardPinSet", payload: { cardId: "c1", isPinned: false } },
  { event: "CardTrashed", payload: { cardId: "c1" } },
  { event: "CardRestored", payload: { cardId: "c1" } },
];

const filled = (template: string, params: Record<string, string>) =>
  template.replace(/\{(\w+)\}/gu, (_, name: string) =>
    encodeURIComponent(params[name] ?? "")
  );

describe("offline sync events", () => {
  test("each event stands for its /v1 write, at that write's method and path", () => {
    for (const event of events) {
      const write = syncWriteOf(event);
      const spec = PUBLIC_API_OPERATIONS[write.operationId];
      expect(write.method).toBe(spec.method as typeof write.method);
      expect(write.path).toBe(filled(spec.path, write.params));
    }
  });

  test("bodies carry the event's own fields", () => {
    expect(syncWriteOf(events[1] as SyncEvent).body).toBe('{"notes":"n"}');
    expect(syncWriteOf(events[2] as SyncEvent).body).toBe(
      '{"isFavorited":true}'
    );
    expect(syncWriteOf(events[4] as SyncEvent).body).toBe("");
  });

  test("the socket URL sits under the API base", () => {
    expect(syncUrl("https://api.teakvault.com/api")).toBe(
      "wss://api.teakvault.com/api/app/sync"
    );
  });

  it.live(
    "a device journals events, and doesn't sync without a credential",
    () =>
      Effect.gen(function* () {
        const identity = yield* newSyncIdentity;
        const program = Effect.gen(function* () {
          for (const event of events) {
            yield* journalWrite(event);
          }
          const journal = yield* EventJournal.EventJournal;
          const entries = yield* journal.entries;
          const synced = yield* syncOnce({
            apiBase: "http://localhost:1/api",
            token: Effect.succeed(null),
          });
          return { entries, synced };
        }).pipe(
          Effect.provide(
            Layer.merge(
              deviceJournal({ identity, journal: EventJournal.layerMemory }),
              Socket.layerWebSocketConstructorGlobal
            )
          )
        );
        const { entries, synced } = yield* program;
        expect(entries.map((entry) => entry.event)).toEqual(
          events.map((event) => event.event)
        );
        expect(synced).toBe(false);
      })
  );
});
