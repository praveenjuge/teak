import { describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/effect-test";
import { Effect } from "effect";
import {
  dealRevisitCards,
  type LoadRevisitPage,
  REVISIT_MAX_REQUESTS,
  REVISIT_WALK_LIMIT,
  type RevisitCard,
  type RevisitPage,
} from "../revisitDeal";

const card = (id: string): RevisitCard =>
  ({ id, content: id, createdAt: 1, type: "text" }) as RevisitCard;
const ids = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);

/** A view of these cards, seven to a page. */
const viewOf =
  (cardIds: string[]): LoadRevisitPage =>
  (cursor) => {
    const offset = Number(cursor ?? 0);
    const isDone = cardIds.length <= offset + 7;
    return Effect.succeed({
      continueCursor: isDone ? null : String(offset + 7),
      isDone,
      page: cardIds.slice(offset, offset + 7).map(card),
    });
  };

const dealt = Effect.fnUntraced(function* (
  loadPage: LoadRevisitPage,
  seen: Iterable<string> = []
) {
  const { cards, exhausted } = yield* dealRevisitCards(loadPage, new Set(seen));
  return { exhausted, ids: cards.map((item) => item.id) };
});

describe("dealRevisitCards", () => {
  test.each([
    [1, [1], [true]],
    [19, [19], [true]],
    [20, [20], [true]],
    [21, [20, 1], [false, true]],
  ])(
    "a view of %d cards deals %j, then is used up",
    (size, sizes, exhaustedFlags) =>
      runTest(
        Effect.scoped(
          Effect.gen(function* () {
            const view = viewOf(ids("c", size));
            const seen: string[] = [];
            for (const [round, expected] of sizes.entries()) {
              const deal = yield* dealt(view, seen);
              expect(deal.ids).toHaveLength(expected);
              expect(deal.exhausted).toBe(exhaustedFlags[round] ?? false);
              seen.push(...deal.ids);
            }
            expect(new Set(seen).size).toBe(size);
          })
        )
      )
  );

  it.live("follows the cursor past an empty Shuffle page", () =>
    Effect.gen(function* () {
      const pages: Record<string, RevisitPage> = {
        start: { continueCursor: "1", isDone: false, page: [] },
        "1": { continueCursor: "2", isDone: false, page: [card("a")] },
        "2": { continueCursor: null, isDone: true, page: [card("b")] },
      };
      const loadPage: LoadRevisitPage = (cursor) =>
        Effect.succeed(pages[cursor ?? "start"] as RevisitPage);
      expect(yield* dealt(loadPage)).toEqual({
        exhausted: true,
        ids: ["a", "b"],
      });
    })
  );

  it.live("stops after its request cap when pages stay empty", () =>
    Effect.gen(function* () {
      let requests = 0;
      const empty: LoadRevisitPage = (cursor) => {
        requests += 1;
        return Effect.succeed({
          continueCursor: String(Number(cursor ?? 0) + 1),
          isDone: false,
          page: [],
        });
      };
      expect(yield* dealt(empty)).toEqual({ exhausted: true, ids: [] });
      expect(requests).toBe(REVISIT_MAX_REQUESTS);
    })
  );

  it.live("stops at the walk limit when every card there was seen", () =>
    Effect.gen(function* () {
      let requests = 0;
      const endless: LoadRevisitPage = (cursor) => {
        requests += 1;
        const offset = Number(cursor ?? 0);
        return Effect.succeed({
          continueCursor: String(offset + 100),
          isDone: false,
          page: ids(`p${offset}-`, 100).map(card),
        });
      };
      const seenEverything = {
        has: () => true,
      } as unknown as ReadonlySet<string>;
      const deal = yield* dealRevisitCards(endless, seenEverything);
      expect(deal).toEqual({ cards: [], exhausted: true });
      expect(requests).toBe(REVISIT_WALK_LIMIT / 100);
    })
  );
});
