import { beforeEach, describe, expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { editEvent, makeEditJournal } from "../../lib/editJournal";

const fresh = (owner: string | undefined) => {
  const store = Effect.runSync(
    Effect.provide(KeyValueStore.KeyValueStore, KeyValueStore.layerMemory)
  );
  const fibers: Fiber.Fiber<unknown, unknown>[] = [];
  const journal = makeEditJournal({
    apiBase: () => "http://localhost:1/api",
    owner: Effect.succeed(owner),
    runFork: (effect) => {
      const fiber = Effect.runFork(effect);
      fibers.push(fiber);
      return fiber;
    },
    store,
    token: Effect.succeed(null),
  });
  const stop = () =>
    Effect.runPromise(Fiber.interruptAll(fibers).pipe(Effect.ignore));
  return { journal, stop, store };
};

describe("edit journal", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    globalThis.IDBKeyRange = IDBKeyRange;
  });

  test("an edit is the card's own changes, nothing else", () => {
    expect(
      editEvent({ addedTags: ["a"], cardId: "c1", tags: ["a", "b"] })
    ).toEqual({
      event: "CardEdited",
      payload: { cardId: "c1", changes: { tags: ["a", "b"] } },
    });
    expect(editEvent({ cardId: "c1", notes: null }).payload).toEqual({
      cardId: "c1",
      changes: { notes: null },
    });
  });

  test("keeps an edit for the signed-in account and marks it unsent", async () => {
    const { journal, stop, store } = fresh("owner-1");
    const kept = await Effect.runPromise(
      journal.write({ cardId: "c1", notes: "offline note" })
    );
    expect(kept).toBe(true);
    expect(await Effect.runPromise(store.get("teakSyncUnsent:owner-1"))).toBe(
      "1"
    );
    expect(
      await Effect.runPromise(store.get("teakSyncIdentity:owner-1"))
    ).toBeString();
    await stop();
  });

  test("keeps nothing when no one is signed in", async () => {
    const { journal, stop } = fresh(undefined);
    expect(
      await Effect.runPromise(journal.write({ cardId: "c1", notes: "x" }))
    ).toBe(false);
    await stop();
  });
});
