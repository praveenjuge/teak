import { beforeAll, describe, expect, test } from "bun:test";
import { queryGeneric } from "convex/server";
import { doc, scenario, TEAK_USER } from "../test/vaultScenario";
import type { Homes } from "./query";
import { runAsConvex } from "./runtime";

// The Convex runtime's database semantics, through `convex/server`'s own
// `ctx.db` over a vault: index ranges in index order, filters, every way
// to read a query, pagination that continues where it stopped, search, and
// IDs. Each case runs a Convex query written for the test.

let homes: Homes;
const cardIds: string[] = [];

const card = (savedAt: number, fields: Record<string, unknown> = {}) =>
  doc("cards", {
    userId: TEAK_USER,
    content: `card saved at ${savedAt}`,
    type: "text",
    savedAt,
    createdAt: savedAt,
    updatedAt: savedAt,
    ...fields,
  });

beforeAll(async () => {
  const world = await scenario();
  homes = world.homes;
  const cards = [
    card(100),
    card(300, { isFavorited: true }),
    card(200),
    card(400, { isDeleted: true }),
    card(500, { isFavorited: true }),
  ];
  cardIds.push(...cards.map((entry) => entry._id));
  await world.put("cards", cards);
  const searchDocument = (index: number, searchableText: string, extra = {}) =>
    doc("cardSearchDocuments", {
      cardId: cardIds[index],
      userId: TEAK_USER,
      searchableText,
      type: "text",
      sourceUpdatedAt: 1,
      cardCreatedAt: 1,
      cardSavedAt: 1,
      cardCreationTime: 1,
      ...extra,
    });
  await world.put("cardSearchDocuments", [
    searchDocument(0, "Sourdough bread starter notes"),
    searchDocument(1, "Bread and butter pudding"),
    searchDocument(2, "Ocean photographs"),
    searchDocument(3, "Sourdough discard crackers", { isDeleted: true }),
  ]);
});

/** Runs a test-defined query as Convex runs one, with no caller. */
const run = <T>(
  handler: (
    ctx: Parameters<Parameters<typeof queryGeneric>[0]["handler"]>[0]
  ) => Promise<T>
): Promise<T> => {
  const fn = queryGeneric({ args: {}, handler }) as unknown as {
    invokeQuery: (args: string) => Promise<string>;
  };
  return runAsConvex({ homes, identity: null }, async () =>
    JSON.parse(await fn.invokeQuery("[{}]"))
  );
};

const savedOrder = (cards: { savedAt?: number }[]) =>
  cards.map((c) => c.savedAt);

describe("index ranges", () => {
  test("read in index order, both ways", async () => {
    const byIndex = (order: "asc" | "desc") =>
      run(async (ctx) =>
        savedOrder(
          await ctx.db
            .query("cards")
            .withIndex("by_user_deleted_saved", (q) =>
              q.eq("userId", TEAK_USER)
            )
            .order(order)
            .collect()
        )
      );
    // A missing `isDeleted` sorts before `true`, as Convex orders values.
    expect(await byIndex("asc")).toEqual([100, 200, 300, 500, 400]);
    expect(await byIndex("desc")).toEqual([400, 500, 300, 200, 100]);
  });

  test("bound a range on the next field, and on a missing value", async () => {
    expect(
      await run(async (ctx) =>
        savedOrder(
          await ctx.db
            .query("cards")
            .withIndex("by_user_deleted_saved", (q) =>
              q
                .eq("userId", TEAK_USER)
                .eq("isDeleted", undefined)
                .gt("savedAt", 150)
                .lte("savedAt", 300)
            )
            .collect()
        )
      )
    ).toEqual([200, 300]);
  });

  test("filter, take, first and unique", async () => {
    const result = await run(async (ctx) => {
      const favorites = await ctx.db
        .query("cards")
        .withIndex("by_user_deleted_saved", (q) => q.eq("userId", TEAK_USER))
        .order("desc")
        .filter((q) => q.eq(q.field("isFavorited"), true))
        .take(1);
      const first = await ctx.db.query("cards").order("asc").first();
      let uniqueError = "";
      try {
        await ctx.db.query("cards").unique();
      } catch (error) {
        uniqueError = (error as Error).message;
      }
      return {
        favorites: savedOrder(favorites),
        first: first?.savedAt,
        uniqueError: uniqueError.split(" from")[0],
      };
    });
    expect(result).toEqual({
      favorites: [500],
      first: 100,
      uniqueError: "unique() query returned more than one result",
    });
  });
});

describe("pagination", () => {
  const pageOf = (
    cursor: string | null,
    numItems: number,
    endCursor?: string
  ) =>
    run(async (ctx) =>
      ctx.db
        .query("cards")
        .withIndex("by_user_deleted_saved", (q) => q.eq("userId", TEAK_USER))
        .order("desc")
        .paginate({ cursor, numItems, endCursor })
    );

  test("continues where the last page stopped, then ends", async () => {
    const first = await pageOf(null, 2);
    const second = await pageOf(first.continueCursor, 2);
    const third = await pageOf(second.continueCursor, 2);
    expect([first, second, third].map((page) => savedOrder(page.page))).toEqual(
      [[400, 500], [300, 200], [100]]
    );
    expect([first.isDone, second.isDone, third.isDone]).toEqual([
      false,
      false,
      true,
    ]);
  });

  test("reloads a page up to its end cursor, whatever its size", async () => {
    const first = await pageOf(null, 2);
    const reloaded = await pageOf(null, 1, first.continueCursor);
    expect(savedOrder(reloaded.page)).toEqual([400, 500]);
    expect(reloaded.continueCursor).toBe(first.continueCursor);
  });

  test("refuses a cursor it didn't write, as Convex does", async () => {
    await expect(pageOf("convex-cursor", 2)).rejects.toThrow("InvalidCursor");
  });
});

describe("search", () => {
  const search = (text: string, extra: (q: never) => never = (q) => q) =>
    run(async (ctx) =>
      (
        await ctx.db
          .query("cardSearchDocuments")
          .withSearchIndex("search_searchableText", (q) =>
            extra(
              q.search("searchableText", text).eq("userId", TEAK_USER) as never
            )
          )
          .collect()
      )
        .map((row) => row.searchableText)
        .sort()
    );

  test("matches any term, the last as a prefix", async () => {
    expect(await search("sourdough pudd")).toEqual([
      "Bread and butter pudding",
      "Sourdough bread starter notes",
      "Sourdough discard crackers",
    ]);
  });

  test("applies the index's filter fields", async () => {
    expect(
      await search("sourdough", (q) =>
        (q as { eq: (f: string, v: unknown) => never }).eq(
          "isDeleted",
          undefined
        )
      )
    ).toEqual(["Sourdough bread starter notes"]);
  });

  test("finds nothing for a query without terms", async () => {
    expect(await search("   ")).toEqual([]);
  });
});

describe("documents by ID", () => {
  test("get with and without a table, and normalizeId", async () => {
    const result = await run(async (ctx) => ({
      named: (await ctx.db.get("cards", cardIds[0] as never))?.savedAt,
      unnamed: (
        (await ctx.db.get(cardIds[1] as never)) as { savedAt?: number } | null
      )?.savedAt,
      missing: await ctx.db.get(
        "cards",
        "k0000000000000000000000000000zzz" as never
      ),
      normalized: ctx.db.normalizeId("cards", cardIds[0] as string),
      otherTable: ctx.db.normalizeId("folders", cardIds[0] as string),
      malformed: ctx.db.normalizeId("cards", "not an id"),
    }));
    expect(result).toEqual({
      named: 100,
      unnamed: 300,
      missing: null,
      normalized: cardIds[0],
      otherTable: null,
      malformed: null,
    });
  });

  test("a table teak-api doesn't hold fails by name", async () => {
    await expect(
      run(async (ctx) => ctx.db.query("devPushLeases" as never).collect())
    ).rejects.toThrow(
      'teak-api doesn\'t hold the Convex table "devPushLeases"'
    );
  });
});
