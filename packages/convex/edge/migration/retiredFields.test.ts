import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "../../_generated/api";
import { newBackend } from "../helpers.testUtils";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

test("the retired card fields are counted on a dry run and cleared on a real one", async () => {
  const t = newBackend();
  const [legacy, current] = await t.run(async (ctx) => [
    await ctx.db.insert("cards", {
      userId: "owner",
      type: "text",
      content: "Old",
      createdAt: 1000,
      updatedAt: 1000,
      placeholderHash: "hash",
      derivativeVersion: "v1",
      derivativeCheckedAt: 1000,
      aiTranscript: "words",
    }),
    await ctx.db.insert("cards", {
      userId: "owner",
      type: "text",
      content: "New",
      createdAt: 2000,
      updatedAt: 2000,
      savedAt: 2000,
    }),
  ]);
  const backfill = (dryRun: boolean) =>
    t.mutation(
      internal.migration.backfillRetiredCardFields.backfillRetiredCardFields,
      { dryRun, once: true }
    );

  expect((await backfill(true)).totals).toEqual({
    examined: 2,
    cardsToClear: 1,
    missingSavedAt: 1,
    skippedDeletingAccounts: 0,
  });
  expect(
    (await t.run((ctx) => ctx.db.get("cards", legacy)))?.placeholderHash
  ).toBe("hash");

  expect((await backfill(false)).totals.cardsToClear).toBe(1);
  const cleared = await t.run((ctx) => ctx.db.get("cards", legacy));
  expect(cleared).toMatchObject({ content: "Old", updatedAt: 1000 });
  expect(cleared?.placeholderHash).toBeUndefined();
  expect(cleared?.derivativeVersion).toBeUndefined();
  expect(cleared?.derivativeCheckedAt).toBeUndefined();
  expect(cleared?.aiTranscript).toBeUndefined();
  expect(await t.run((ctx) => ctx.db.get("cards", current))).toMatchObject({
    content: "New",
  });
  expect((await backfill(false)).totals.cardsToClear).toBe(0);
});

test("a full run pages through every card and leaves a deleting account's cards alone", async () => {
  const t = newBackend();
  const legacy = { placeholderHash: "hash", aiTranscript: "words" };
  const [kept, ...cleared] = await t.run(async (ctx) => {
    await ctx.db.insert("accountDeletionStates", {
      startedAt: 1000,
      userId: "leaving",
    });
    const insert = (userId: string, createdAt: number) =>
      ctx.db.insert("cards", {
        userId,
        type: "text",
        content: "Card",
        createdAt,
        updatedAt: createdAt,
        savedAt: createdAt,
        ...legacy,
      });
    return [
      await insert("leaving", 1000),
      await insert("owner", 2000),
      await insert("owner", 3000),
      await insert("other", 4000),
    ];
  });

  const first = await t.mutation(
    internal.migration.backfillRetiredCardFields.backfillRetiredCardFields,
    { dryRun: false, batchSize: 1 }
  );
  expect(first.continuationScheduled).toBe(true);
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  const cards = await t.run(async (ctx) => [
    await ctx.db.get("cards", kept),
    ...(await Promise.all(cleared.map((id) => ctx.db.get("cards", id)))),
  ]);
  expect(cards.map((card) => card?.placeholderHash)).toEqual([
    "hash",
    undefined,
    undefined,
    undefined,
  ]);
});

test("a tag sync state without tagGeneration gets its chain's generation", async () => {
  const t = newBackend();
  const [old, current] = await t.run(async (ctx) => {
    const cardId = await ctx.db.insert("cards", {
      userId: "owner",
      type: "text",
      content: "Card",
      createdAt: 1000,
      updatedAt: 1000,
    });
    const state = {
      cardId,
      phase: "complete" as const,
      offset: 0,
      pending: false,
    };
    return [
      await ctx.db.insert("cardSearchTagSyncStates", {
        ...state,
        generation: 4,
      }),
      await ctx.db.insert("cardSearchTagSyncStates", {
        ...state,
        generation: 7,
        tagGeneration: 5,
      }),
    ];
  });
  const backfill = (dryRun: boolean) =>
    t.mutation(internal.migration.backfillTagGeneration.backfillTagGeneration, {
      dryRun,
      once: true,
    });

  expect((await backfill(true)).totals.statesToUpdate).toBe(1);
  expect(
    (await t.run((ctx) => ctx.db.get("cardSearchTagSyncStates", old)))
      ?.tagGeneration
  ).toBeUndefined();
  expect((await backfill(false)).totals.statesToUpdate).toBe(1);
  const states = await t.run(async (ctx) => [
    await ctx.db.get("cardSearchTagSyncStates", old),
    await ctx.db.get("cardSearchTagSyncStates", current),
  ]);
  expect(states.map((state) => state?.tagGeneration)).toEqual([4, 5]);
});
