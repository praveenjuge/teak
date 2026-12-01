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
  const folder = (name: string, activeCardCount?: number) => ({
    userId: "owner",
    name,
    nameKey: name,
    kind: "manual" as const,
    createdAt: 1000,
    updatedAt: 1000,
    ...(activeCardCount === undefined ? {} : { activeCardCount }),
  });
  const [withoutBase, withBase, current] = await t.run(async (ctx) => {
    const ids = [
      await ctx.db.insert("folders", folder("a", 7)),
      await ctx.db.insert("folders", folder("b", 3)),
      await ctx.db.insert("folders", folder("c")),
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
    examined: 3,
    basesToInsert: 1,
    countsToUnset: 2,
    skippedDeletingAccounts: 0,
  });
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

test("a photo's takenAt becomes its clock time when it has none, then goes", async () => {
  const t = newBackend();
  const clock = Date.parse("2026-05-17T14:30:05Z");
  const image = (exif: Record<string, number>) => ({
    userId: "owner",
    type: "image" as const,
    content: "",
    createdAt: 1000,
    updatedAt: 1000,
    savedAt: 1000,
    fileMetadata: { width: 40, height: 30, exif: { iso: 400, ...exif } },
  });
  const [old, withOffset, current] = await t.run(async (ctx) => [
    await ctx.db.insert("cards", image({ takenAt: clock })),
    await ctx.db.insert(
      "cards",
      image({ takenAt: clock - 330 * 60_000, takenAtOffset: 330 })
    ),
    await ctx.db.insert(
      "cards",
      image({ takenAt: clock - 330 * 60_000, takenAtClock: clock })
    ),
  ]);

  expect(
    (await t.mutation(run.moveExifTakenAtToClock, { once: true })).totals
  ).toEqual({
    examined: 3,
    clocksToFill: 2,
    takenAtToUnset: 3,
    skippedDeletingAccounts: 0,
  });
  await t.mutation(run.moveExifTakenAtToClock, { dryRun: false, once: true });
  const exifOf = async (id: typeof old) =>
    (await t.run((ctx) => ctx.db.get("cards", id)))?.fileMetadata;
  expect(await exifOf(old)).toEqual({
    width: 40,
    height: 30,
    exif: { iso: 400, takenAtClock: clock },
  });
  expect((await exifOf(withOffset))?.exif).toEqual({
    iso: 400,
    takenAtClock: clock,
    takenAtOffset: 330,
  });
  expect((await exifOf(current))?.exif).toEqual({
    iso: 400,
    takenAtClock: clock,
  });
  expect((await t.run((ctx) => ctx.db.get("cards", old)))?.updatedAt).toBe(
    1000
  );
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
  expect(
    (await t.mutation(run.rewriteOneTabImports, { dryRun: false })).totals
  ).toEqual({ examined: 2, jobsToRewrite: 1 });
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
