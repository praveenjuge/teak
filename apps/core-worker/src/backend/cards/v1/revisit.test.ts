import { setSystemTime } from "bun:test";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents, testSession, writeV1 } from "../../test/writeCalls";
import * as vault from "../../vault/schema";

const DAY = 24 * 60 * 60 * 1000;
const NOON = Date.UTC(2026, 11, 27, 12);

let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      setSystemTime(new Date(NOON));
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);
afterEach(() => {
  setSystemTime();
});

const at = (time: number) => setSystemTime(new Date(time));

const send = (
  operationId: Parameters<typeof writeV1>[1],
  body: Record<string, unknown> | undefined,
  cardId?: string
) =>
  writeV1(world, operationId, {
    session: testSession(TEAK_USER),
    ...(body ? { body } : {}),
    ...(cardId ? { params: { cardId } } : {}),
  });

/** Cards saved `daysAgo` days before the test's noon, ten seconds apart. */
const save = Effect.fnUntraced(function* (
  name: string,
  count: number,
  daysAgo: number,
  tags?: string[]
) {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    at(NOON - daysAgo * DAY + index * 10_000);
    const answer = yield* send("createCard", {
      content: `${name} ${index}`,
      ...(tags ? { tags } : {}),
    });
    expect(answer.status).toBe(200);
    ids.push(answer.body.cardId);
  }
  at(NOON);
  return ids;
});

const deal = Effect.fnUntraced(function* (body: Record<string, unknown> = {}) {
  const answer = yield* send("dealRevisitDeck", body);
  expect(answer.status).toBe(200);
  return {
    hasMore: answer.body.hasMore as boolean,
    ids: (answer.body.items as { id: string }[]).map(({ id }) => id),
  };
});

const keep = (id: string, kept = true) =>
  Effect.map(send("recordCardRevisited", { kept }, id), ({ status }) =>
    expect(status).toBe(204)
  );

describe("the day's Revisit deck", () => {
  it.live("is the same each time it is asked for, and new the next day", () =>
    Effect.gen(function* () {
      yield* save("old", 60, 90);
      const first = yield* deal();
      expect(first.ids).toHaveLength(20);
      expect(first.hasMore).toBe(true);
      at(NOON + 60_000);
      expect(yield* deal()).toEqual(first);
      at(NOON + DAY);
      expect((yield* deal()).ids).not.toEqual(first.ids);
    })
  );

  it.live("starts a new day at the person's midnight", () =>
    Effect.gen(function* () {
      yield* save("old", 60, 90);
      at(Date.UTC(2026, 11, 27, 18, 0));
      const evening = yield* deal({ timeZone: "Asia/Kolkata" });
      at(Date.UTC(2026, 11, 27, 18, 29));
      expect(yield* deal({ timeZone: "Asia/Kolkata" })).toEqual(evening);
      at(Date.UTC(2026, 11, 27, 18, 31));
      const next = yield* deal({ timeZone: "Asia/Kolkata" });
      expect(next.ids).not.toEqual(evening.ids);
      // A laptop still on yesterday follows the phone.
      expect(yield* deal({ timeZone: "America/New_York" })).toEqual(next);
      expect(yield* deal({ timeZone: "Not/AZone" })).toEqual(next);
    })
  );

  it.live("picks cards not looked at lately, then the longest unseen", () =>
    Effect.gen(function* () {
      const old = yield* save("old", 6, 90);
      const older = yield* save("recent", 3, 5);
      const newer = yield* save("today", 3, 1);
      const opened = old[0] as string;
      at(NOON - 2 * DAY);
      yield* send("recordCardOpened", undefined, opened);
      at(NOON);
      const { hasMore, ids } = yield* deal();
      expect(hasMore).toBe(false);
      expect(new Set(ids.slice(0, 5))).toEqual(new Set(old.slice(1)));
      expect(ids.slice(5)).toEqual([...older, opened, ...newer]);
    })
  );

  it.live("goes on where another device left it, then deals new cards", () =>
    Effect.gen(function* () {
      yield* save("old", 25, 90);
      const { ids } = yield* deal();
      const [kept, archived, trashed, ...rest] = ids as [
        string,
        string,
        string,
        ...string[],
      ];
      at(NOON + 1000);
      yield* keep(kept);
      yield* send("updateCard", { isArchived: true }, archived);
      yield* send("deleteCard", undefined, trashed);
      expect((yield* deal()).ids).toEqual(rest);
      yield* keep(kept, false);
      yield* send("updateCard", { isArchived: false }, archived);
      expect((yield* deal()).ids).toEqual([kept, archived, ...rest]);

      const next = yield* deal({ seen: ids });
      expect(next.ids).toHaveLength(5);
      expect(next.hasMore).toBe(false);
      expect(next.ids.some((id) => ids.includes(id))).toBe(false);
      expect((yield* deal({ seen: [...ids, ...next.ids] })).ids).toEqual([]);

      const again = yield* deal({ startOver: true });
      expect(again.ids).toHaveLength(20);
      expect(yield* deal()).toEqual(again);
    })
  );

  it.live("puts a kept card behind the others the next day", () =>
    Effect.gen(function* () {
      yield* save("old", 21, 90);
      const { ids } = yield* deal();
      at(NOON + 1000);
      yield* keep(ids[0] as string);
      at(NOON + DAY);
      const next = yield* deal();
      expect(next.ids).toHaveLength(20);
      expect(next.ids).not.toContain(ids[0]);
    })
  );

  it.live("deals each view its own cards", () =>
    Effect.gen(function* () {
      yield* save("old", 22, 90);
      const tagged = yield* save("tagged", 3, 80, ["plants"]);
      const hidden = yield* save("hidden", 1, 70, ["secret"]);
      const everything = yield* deal();
      expect(new Set((yield* deal({ tag: "plants" })).ids)).toEqual(
        new Set(tagged)
      );
      expect(new Set((yield* deal({ q: "tagged" })).ids)).toEqual(
        new Set(tagged)
      );
      expect(yield* deal()).toEqual(everything);
      const rest = yield* deal({ seen: everything.ids });
      expect([...everything.ids, ...rest.ids]).not.toContain(hidden[0]);
    })
  );

  it.live("keeping a card changes nothing apps show", () =>
    Effect.gen(function* () {
      const [id] = (yield* save("old", 1, 90)) as [string];
      const notifications: string[] = [];
      const plain = world.writeStores;
      world.writeStores = {
        ...plain,
        vault: { ...plain.vault, changed: (name) => notifications.push(name) },
      };
      yield* keep(id);
      expect(notifications).toEqual(["card_opens"]);
      expect(
        documents(world, vault.cards).find((card) => card.id === id)
      ).toMatchObject({ revisitedAt: NOON, updatedAt: NOON - 90 * DAY });
    })
  );

  it.live("refuses a card in Trash and fields it doesn't know", () =>
    Effect.gen(function* () {
      const [id] = (yield* save("old", 1, 90)) as [string];
      yield* send("deleteCard", undefined, id);
      expect(
        (yield* send("recordCardRevisited", { kept: true }, id)).status
      ).toBe(404);
      expect((yield* send("dealRevisitDeck", { trashed: true })).status).toBe(
        400
      );
    })
  );
});
