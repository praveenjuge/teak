import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "../../_generated/api";
import { newBackend } from "../helpers.testUtils";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

const run = internal.migration.backfillExifTakenAt;
const clock = Date.parse("2026-05-17T14:30:05Z");
const legacy = { takenAt: clock - 330 * 60_000 };
const current = {
  takenAt: clock - 330 * 60_000,
  takenAtClock: clock,
  takenAtOffset: 330,
};

const image = (
  userId: string,
  exif: Record<string, number>,
  extra: Record<string, unknown> = {}
) => ({
  userId,
  type: "image" as const,
  content: "",
  fileKey: `files/${userId}/photo.jpg`,
  createdAt: 1000,
  updatedAt: 1000,
  savedAt: 1000,
  fileMetadata: { width: 40, height: 30, exif: { iso: 400, ...exif } },
  ...extra,
});

const seed = (t: ReturnType<typeof newBackend>) =>
  t.run(async (ctx) => {
    await ctx.db.insert("accountDeletionStates", {
      generation: 1,
      stage: 0,
      startedAt: 1000,
      userId: "leaving",
    });
    return {
      legacy: await ctx.db.insert("cards", image("owner", legacy)),
      current: await ctx.db.insert("cards", image("owner", current)),
      trashed: await ctx.db.insert(
        "cards",
        image("owner", legacy, { isDeleted: true, deletedAt: 1000 })
      ),
      leaving: await ctx.db.insert("cards", image("leaving", legacy)),
    };
  });

test("only photos without their clock time get a new run", async () => {
  const t = newBackend();
  const ids = await seed(t);
  const runs = () =>
    t.run((ctx) => ctx.db.query("workflowDispatches").collect());

  expect(
    (await t.mutation(run.rereadLegacyExif, { once: true })).totals
  ).toEqual({
    examined: 4,
    runsToQueue: 1,
    inFlight: 0,
    cannotReread: 1,
    skippedDeletingAccounts: 1,
  });
  expect(await runs()).toHaveLength(0);

  await t.mutation(run.rereadLegacyExif, { dryRun: false, once: true });
  const queued = await runs();
  expect(queued.map((row) => row.cardId)).toEqual([ids.legacy]);
  expect(
    (await t.run((ctx) => ctx.db.get("cards", ids.current)))?.processingRev
  ).toBeUndefined();
});

test("takenAt goes from every photo, counting those left without a time", async () => {
  const t = newBackend();
  const ids = await seed(t);
  const exifOf = async (id: typeof ids.legacy) =>
    (await t.run((ctx) => ctx.db.get("cards", id)))?.fileMetadata?.exif;

  expect(
    (await t.mutation(run.unsetExifTakenAt, { once: true })).totals
  ).toEqual({
    examined: 4,
    takenAtToUnset: 3,
    withoutClock: 2,
    skippedDeletingAccounts: 1,
  });
  expect(await exifOf(ids.current)).toEqual({ iso: 400, ...current });

  await t.mutation(run.unsetExifTakenAt, { dryRun: false, once: true });
  expect(await exifOf(ids.legacy)).toEqual({ iso: 400 });
  expect(await exifOf(ids.current)).toEqual({
    iso: 400,
    takenAtClock: clock,
    takenAtOffset: 330,
  });
  expect(await exifOf(ids.leaving)).toEqual({ iso: 400, ...legacy });
  expect(
    (await t.run((ctx) => ctx.db.get("cards", ids.current)))?.updatedAt
  ).toBe(1000);
});
