import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "../../_generated/api";
import { newBackend } from "../helpers.testUtils";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

const run = internal.migration.backfillUnusedFields;
const savedAt = internal.migration.backfillCardSavedAt;

test("users lose their role only on a real run", async () => {
  const t = newBackend();
  const admin = await t.run((ctx) =>
    ctx.db.insert("users", {
      teakUserId: "owner",
      email: "owner@example.com",
      emailVerified: true,
      role: "admin",
    })
  );
  expect((await t.mutation(run.unsetUserRoles, { once: true })).totals).toEqual(
    { examined: 1, rolesToUnset: 1 }
  );
  expect((await t.run((ctx) => ctx.db.get("users", admin)))?.role).toBe(
    "admin"
  );
  await t.mutation(run.unsetUserRoles, { dryRun: false, once: true });
  expect(
    (await t.run((ctx) => ctx.db.get("users", admin)))?.role
  ).toBeUndefined();
});

test("a folder keeps its count when its stored one is unset", async () => {
  const t = newBackend();
  const folder = (
    name: string,
    activeCardCount?: number,
    userId = "owner"
  ) => ({
    userId,
    name,
    nameKey: name,
    kind: "manual" as const,
    createdAt: 1000,
    updatedAt: 1000,
    ...(activeCardCount === undefined ? {} : { activeCardCount }),
  });
  const [withoutBase, withBase, current, leaving] = await t.run(async (ctx) => {
    await ctx.db.insert("accountDeletionStates", {
      generation: 1,
      stage: 0,
      startedAt: 1000,
      userId: "leaving",
    });
    const ids = [
      await ctx.db.insert("folders", folder("a", 7)),
      await ctx.db.insert("folders", folder("b", 3)),
      await ctx.db.insert("folders", folder("c")),
      await ctx.db.insert("folders", folder("d", 5, "leaving")),
    ];
    await ctx.db.insert("folderCardCounts", {
      folderId: ids[1],
      userId: "owner",
      shard: 0,
      count: 3,
    });
    return ids;
  });

  expect(
    (await t.mutation(run.unsetFolderActiveCardCounts, { once: true })).totals
  ).toEqual({
    examined: 4,
    basesToInsert: 1,
    countsToUnset: 2,
    skippedDeletingAccounts: 1,
  });
  expect(
    (await t.run((ctx) => ctx.db.get("folders", withoutBase)))?.activeCardCount
  ).toBe(7);
  expect(
    await t.run((ctx) => ctx.db.query("folderCardCounts").collect())
  ).toHaveLength(1);
  await t.mutation(run.unsetFolderActiveCardCounts, {
    dryRun: false,
    once: true,
  });
  const after = await t.run(async (ctx) => ({
    folders: await Promise.all(
      [withoutBase, withBase, current].map((id) => ctx.db.get("folders", id))
    ),
    counts: await ctx.db.query("folderCardCounts").collect(),
  }));
  for (const row of after.folders) {
    expect(row?.activeCardCount).toBeUndefined();
  }
  expect(
    (await t.run((ctx) => ctx.db.get("folders", leaving)))?.activeCardCount
  ).toBe(5);
  expect(
    after.counts.map(({ folderId, shard, count }) => ({
      folderId,
      shard,
      count,
    }))
  ).toEqual(
    expect.arrayContaining([
      { folderId: withoutBase, shard: 0, count: 7 },
      { folderId: withBase, shard: 0, count: 3 },
    ])
  );
  expect(after.counts).toHaveLength(2);
});

test("takenAt goes only from photos that have their clock time", async () => {
  const t = newBackend();
  const clock = Date.parse("2026-05-17T14:30:05Z");
  const image = (userId: string, exif: Record<string, number>) => ({
    userId,
    type: "image" as const,
    content: "",
    createdAt: 1000,
    updatedAt: 1000,
    savedAt: 1000,
    fileMetadata: { width: 40, height: 30, exif: { iso: 400, ...exif } },
  });
  // Before takenAtClock, a photo with an offset stored only the instant, so
  // its clock time can't be worked out and takenAt stays.
  const legacy = { takenAt: clock - 330 * 60_000 };
  const current = {
    takenAt: clock - 330 * 60_000,
    takenAtClock: clock,
    takenAtOffset: 330,
  };
  const ids = await t.run(async (ctx) => {
    await ctx.db.insert("accountDeletionStates", {
      generation: 1,
      stage: 0,
      startedAt: 1000,
      userId: "leaving",
    });
    return {
      legacy: await ctx.db.insert("cards", image("owner", legacy)),
      current: await ctx.db.insert("cards", image("owner", current)),
      leaving: await ctx.db.insert("cards", image("leaving", current)),
    };
  });
  const exifOf = async (id: typeof ids.legacy) =>
    (await t.run((ctx) => ctx.db.get("cards", id)))?.fileMetadata?.exif;

  expect(
    (await t.mutation(run.unsetExifTakenAt, { once: true })).totals
  ).toEqual({
    examined: 3,
    takenAtToUnset: 1,
    keptWithoutClock: 1,
    skippedDeletingAccounts: 1,
  });
  expect(await exifOf(ids.current)).toEqual({ iso: 400, ...current });

  await t.mutation(run.unsetExifTakenAt, { dryRun: false, once: true });
  expect(await exifOf(ids.legacy)).toEqual({ iso: 400, ...legacy });
  expect(await exifOf(ids.current)).toEqual({
    iso: 400,
    takenAtClock: clock,
    takenAtOffset: 330,
  });
  expect(await exifOf(ids.leaving)).toEqual({ iso: 400, ...current });
  expect(
    (await t.run((ctx) => ctx.db.get("cards", ids.current)))?.updatedAt
  ).toBe(1000);
});

test("OneTab imports become text-file-of-links imports", async () => {
  const t = newBackend();
  const job = (mode: "onetab" | "archive") => ({
    createdAt: 1000,
    createdCount: 0,
    failedCount: 0,
    fileLastModified: 1000,
    fileName: "export.txt",
    fileSize: 10,
    mode,
    parsedCount: 0,
    phase: "Done",
    processedCount: 0,
    skippedCount: 0,
    sourceKey: "users/u1/cards/pending/import-source/a.txt",
    status: "completed" as const,
    updatedAt: 1000,
    userId: "owner",
  });
  const [oneTab, archive] = await t.run(async (ctx) => [
    await ctx.db.insert("importJobs", job("onetab")),
    await ctx.db.insert("importJobs", job("archive")),
  ]);
  expect((await t.mutation(run.rewriteOneTabImports, {})).totals).toEqual({
    examined: 2,
    jobsToRewrite: 1,
    skippedDeletingAccounts: 0,
  });
  expect((await t.run((ctx) => ctx.db.get("importJobs", oneTab)))?.mode).toBe(
    "onetab"
  );
  await t.mutation(run.rewriteOneTabImports, { dryRun: false });
  const modes = await t.run(async (ctx) => [
    (await ctx.db.get("importJobs", oneTab))?.mode,
    (await ctx.db.get("importJobs", archive))?.mode,
  ]);
  expect(modes).toEqual(["links", "archive"]);
});

test("folder, tag and search rows get their card's savedAt", async () => {
  const t = newBackend();
  const ids = await t.run(async (ctx) => {
    const card = await ctx.db.insert("cards", {
      userId: "owner",
      type: "text",
      content: "Hi",
      createdAt: 1000,
      updatedAt: 1000,
      savedAt: 5000,
    });
    const folderId = await ctx.db.insert("folders", {
      userId: "owner",
      name: "a",
      nameKey: "a",
      kind: "manual",
      createdAt: 1000,
      updatedAt: 1000,
    });
    const row = { cardId: card, userId: "owner", type: "text" as const };
    return {
      folderCard: await ctx.db.insert("folderCards", {
        ...row,
        folderId,
        cardCreatedAt: 1000,
        addedAt: 1000,
      }),
      tag: await ctx.db.insert("cardSearchTags", {
        ...row,
        tag: "x",
        cardCreatedAt: 1000,
        sourceUpdatedAt: 1000,
        syncGeneration: 1,
      }),
      document: await ctx.db.insert("cardSearchDocuments", {
        ...row,
        searchableText: "hi",
        sourceUpdatedAt: 1000,
        cardCreatedAt: 1000,
        cardCreationTime: 1000,
      }),
    };
  });
  for (const backfill of [
    savedAt.fillFolderCardSavedAt,
    savedAt.fillSearchTagSavedAt,
    savedAt.fillSearchDocumentSavedAt,
  ]) {
    expect((await t.mutation(backfill, {})).totals).toEqual({
      examined: 1,
      rowsToFill: 1,
      skippedDeletingAccounts: 0,
    });
    await t.mutation(backfill, { dryRun: false });
  }
  const rows = await t.run(async (ctx) => [
    (await ctx.db.get("folderCards", ids.folderCard))?.cardSavedAt,
    (await ctx.db.get("cardSearchTags", ids.tag))?.cardSavedAt,
    (await ctx.db.get("cardSearchDocuments", ids.document))?.cardSavedAt,
  ]);
  expect(rows).toEqual([5000, 5000, 5000]);
});
