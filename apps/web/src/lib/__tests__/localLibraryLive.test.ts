import { afterAll, beforeAll, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import type { ClientCard } from "../cardTypes";
import { followLocalLibrary } from "../localLibrary/library";
import {
  type BroughtCards,
  localLibraryChanged,
  localPage,
  readsLocally,
} from "../localLibrary/reader";
import {
  addWaitingEdit,
  dropWaitingEdits,
  waitingEdits,
  withEdits,
} from "../waitingEdits";

const LIBRARY = ["app", "listLibraryCards", { query: {} }];
const names = ["indexedDB", "IDBKeyRange", "window"] as const;
const before = names.map((name) =>
  Object.getOwnPropertyDescriptor(globalThis, name)
);

beforeAll(() => {
  const values = [new IDBFactory(), IDBKeyRange, globalThis];
  for (const [index, name] of names.entries()) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value: values[index],
      writable: true,
    });
  }
});

afterAll(() => {
  for (const [index, name] of names.entries()) {
    const was = before[index];
    if (was) {
      Object.defineProperty(globalThis, name, was);
    } else {
      Reflect.deleteProperty(globalThis, name);
    }
  }
});

const card = (id: string, fields: Record<string, unknown> = {}) =>
  ({
    aiTags: [],
    createdAt: 1000,
    folderIds: [],
    id,
    isDeleted: false,
    savedAt: 1000,
    tags: [],
    title: id,
    type: "text",
    updatedAt: 1000,
    ...fields,
  }) as unknown as ClientCard;

const brought = (...cards: ClientCard[]): BroughtCards =>
  new Map(cards.map((each) => [each.id, each]));

const until = (done: () => boolean) =>
  Effect.gen(function* () {
    for (let tries = 0; tries < 200 && !done(); tries += 1) {
      yield* Effect.sleep(5);
    }
    expect(done()).toBe(true);
  });

/** A copy of a library of two cards, with its first reads over. */
const openCopy = Effect.fnUntraced(function* (userId: string) {
  const seen = { down: false, epoch: 0, refreshes: 0, since: [] as unknown[] };
  yield* followLocalLibrary({
    call: ((_: string, { query }: { query: { since: number } }) =>
      Effect.suspend(() => {
        if (seen.down) {
          return Effect.fail("unreachable");
        }
        seen.since.push(query.since);
        return Effect.succeed({
          deletedIds: [],
          items: query.since === 0 ? [card("a"), card("b")] : [],
          pageInfo: { hasMore: false, nextCursor: null },
        });
      })) as never,
    refresh: Effect.sync(() => {
      seen.refreshes += 1;
    }),
    userId,
    waitingEdits,
    withEdits,
    writeEpoch: () => seen.epoch,
  }).pipe(Effect.forkScoped);
  yield* until(() => readsLocally(LIBRARY) && seen.since.length === 2);
  yield* Effect.sleep(20);
  const titles = Effect.gen(function* () {
    const page = localPage(LIBRARY, { cursor: null, numItems: 10 });
    const answer = (yield* page ?? Effect.die("no copy")) as {
      items: ClientCard[];
    };
    return answer.items.map(({ title }) => title).sort();
  });
  return { seen, titles };
});

it.live("cards a live change brings go into the copy without a read", () =>
  Effect.gen(function* () {
    const { seen, titles } = yield* openCopy("brought");
    const shown = seen.refreshes;
    localLibraryChanged(
      brought(
        card("a", { title: "A2", updatedAt: 5000 }),
        card("b", { isDeleted: true, updatedAt: 5000 }),
        card("c", { updatedAt: 5000 })
      )
    );
    yield* until(() => seen.refreshes > shown);
    expect(yield* titles).toEqual(["A2", "c"]);
    // An answer that comes late never brings an older card back.
    localLibraryChanged(brought(card("a", { title: "old" })));
    yield* Effect.sleep(30);
    expect(yield* titles).toEqual(["A2", "c"]);
    expect(seen.since).toHaveLength(2);

    // The next read of the feed starts where the feed was left.
    localLibraryChanged();
    yield* until(() => seen.since.length === 3);
    expect(seen.since[2]).toBe(seen.since[1]);
  }).pipe(Effect.scoped)
);

it.live("after this app's own write the changes are read", () =>
  Effect.gen(function* () {
    const { seen } = yield* openCopy("own");
    seen.epoch = 1;
    localLibraryChanged(brought(card("a", { updatedAt: 5000 })));
    yield* until(() => seen.since.length === 3);
  }).pipe(Effect.scoped)
);

it.live("an edit still to sync shows, and only until it is dropped", () =>
  Effect.gen(function* () {
    const { titles } = yield* openCopy("waiting-edit");
    addWaitingEdit(
      { cardIds: ["a"], edit: (now) => ({ ...now, title: "edited" }) },
      1
    );
    expect(yield* titles).toEqual(["b", "edited"]);
    dropWaitingEdits(waitingEdits());
    expect(yield* titles).toEqual(["a", "b"]);
  })
);

it.live("a card just saved stays when the connection drops right after", () =>
  Effect.gen(function* () {
    const { seen, titles } = yield* openCopy("dropped");
    seen.down = true;
    seen.epoch += 1;
    localLibraryChanged(brought(card("c")));
    expect(yield* titles).toEqual(["a", "b", "c"]);
  })
);
