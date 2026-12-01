import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalMutation } from "../_generated/server";
import { createAccountDeletionGate } from "../accountDeletion/gate";
import { backfillArgs, backfillReturns, runBackfillPage } from "./runner";

// Each backfill below clears data nothing reads any more, so the schema can
// drop it. They write through the raw database: no card trigger runs and
// `updatedAt` stays as it is. Rows of an account being deleted are left to
// that deletion, which owns them.

const roleTotals = v.object({ examined: v.number(), rolesToUnset: v.number() });
const rolePage = backfillReturns(roleTotals);

/** Unsets `users.role`, which nothing reads since the admin console went. */
export const unsetUserRoles = internalMutation({
  args: backfillArgs(roleTotals),
  returns: rolePage,
  handler: (ctx, args): Promise<typeof rolePage.type> =>
    runBackfillPage(ctx, args, {
      empty: () => ({ examined: 0, rolesToUnset: 0 }),
      name: "unsetUserRoles",
      read: (cursor, numItems) =>
        ctx.db.query("users").paginate({ cursor, numItems }),
      self: internal.migration.backfillUnusedFields.unsetUserRoles,
      visit: async (users, batch, dryRun) => {
        for (const user of users) {
          batch.examined += 1;
          if (user.role === undefined) {
            continue;
          }
          batch.rolesToUnset += 1;
          if (!dryRun) {
            await ctx.db.patch("users", user._id, { role: undefined });
          }
        }
      },
    }),
});

const folderTotals = v.object({
  examined: v.number(),
  basesToInsert: v.number(),
  countsToUnset: v.number(),
  skippedDeletingAccounts: v.number(),
});
const folderPage = backfillReturns(folderTotals);

/**
 * Unsets `folders.activeCardCount`. A folder that still has no
 * `folderCardCounts` base row gets one holding that count first, so its
 * total stays right.
 */
export const unsetFolderActiveCardCounts = internalMutation({
  args: backfillArgs(folderTotals),
  returns: folderPage,
  handler: (ctx, args): Promise<typeof folderPage.type> =>
    runBackfillPage(ctx, args, {
      empty: () => ({
        examined: 0,
        basesToInsert: 0,
        countsToUnset: 0,
        skippedDeletingAccounts: 0,
      }),
      name: "unsetFolderActiveCardCounts",
      read: (cursor, numItems) =>
        ctx.db.query("folders").paginate({ cursor, numItems }),
      self: internal.migration.backfillUnusedFields.unsetFolderActiveCardCounts,
      visit: async (folders, batch, dryRun) => {
        const accountDeleting = createAccountDeletionGate(ctx);
        for (const folder of folders) {
          batch.examined += 1;
          if (folder.activeCardCount === undefined) {
            continue;
          }
          if (await accountDeleting(folder.userId)) {
            batch.skippedDeletingAccounts += 1;
            continue;
          }
          const base = await ctx.db
            .query("folderCardCounts")
            .withIndex("by_folderId_and_shard", (q) =>
              q.eq("folderId", folder._id).eq("shard", 0)
            )
            .unique();
          if (!base) {
            batch.basesToInsert += 1;
          }
          batch.countsToUnset += 1;
          if (dryRun) {
            continue;
          }
          if (!base) {
            await ctx.db.insert("folderCardCounts", {
              folderId: folder._id,
              userId: folder.userId,
              shard: 0,
              count: folder.activeCardCount,
            });
          }
          await ctx.db.patch("folders", folder._id, {
            activeCardCount: undefined,
          });
        }
      },
    }),
});

const exifTotals = v.object({
  examined: v.number(),
  takenAtToUnset: v.number(),
  keptWithoutClock: v.number(),
  skippedDeletingAccounts: v.number(),
});
const exifPage = backfillReturns(exifTotals);

/**
 * Unsets `exif.takenAt` on photos that also have `takenAtClock`, which the
 * apps show instead. A photo processed before `takenAtClock` existed keeps
 * `takenAt`: when its camera recorded an offset, `takenAt` is that instant
 * and the offset wasn't stored, so its clock time can't be worked out from
 * the card. Only reading its EXIF again could.
 */
export const unsetExifTakenAt = internalMutation({
  args: backfillArgs(exifTotals),
  returns: exifPage,
  handler: (ctx, args): Promise<typeof exifPage.type> =>
    runBackfillPage(ctx, args, {
      empty: () => ({
        examined: 0,
        takenAtToUnset: 0,
        keptWithoutClock: 0,
        skippedDeletingAccounts: 0,
      }),
      name: "unsetExifTakenAt",
      read: (cursor, numItems) =>
        ctx.db.query("cards").paginate({ cursor, numItems }),
      self: internal.migration.backfillUnusedFields.unsetExifTakenAt,
      visit: async (cards, batch, dryRun) => {
        const accountDeleting = createAccountDeletionGate(ctx);
        for (const card of cards) {
          batch.examined += 1;
          const fileMetadata = card.fileMetadata;
          const exif = fileMetadata?.exif;
          if (!(fileMetadata && exif) || exif.takenAt === undefined) {
            continue;
          }
          if (exif.takenAtClock === undefined) {
            batch.keptWithoutClock += 1;
            continue;
          }
          if (await accountDeleting(card.userId)) {
            batch.skippedDeletingAccounts += 1;
            continue;
          }
          batch.takenAtToUnset += 1;
          if (!dryRun) {
            const { takenAt: _takenAt, ...rest } = exif;
            await ctx.db.patch("cards", card._id, {
              fileMetadata: { ...fileMetadata, exif: rest },
            });
          }
        }
      },
    }),
});

const importTotals = v.object({
  examined: v.number(),
  jobsToRewrite: v.number(),
  skippedDeletingAccounts: v.number(),
});
const importPage = backfillReturns(importTotals);

/**
 * Rewrites import jobs started as `onetab` to `links`, which reads the same
 * file, so the `onetab` mode can go.
 */
export const rewriteOneTabImports = internalMutation({
  args: backfillArgs(importTotals),
  returns: importPage,
  handler: (ctx, args): Promise<typeof importPage.type> =>
    runBackfillPage(ctx, args, {
      empty: () => ({
        examined: 0,
        jobsToRewrite: 0,
        skippedDeletingAccounts: 0,
      }),
      name: "rewriteOneTabImports",
      read: (cursor, numItems) =>
        ctx.db.query("importJobs").paginate({ cursor, numItems }),
      self: internal.migration.backfillUnusedFields.rewriteOneTabImports,
      visit: async (jobs, batch, dryRun) => {
        const accountDeleting = createAccountDeletionGate(ctx);
        for (const job of jobs) {
          batch.examined += 1;
          if (job.mode !== "onetab") {
            continue;
          }
          if (await accountDeleting(job.userId)) {
            batch.skippedDeletingAccounts += 1;
            continue;
          }
          batch.jobsToRewrite += 1;
          if (!dryRun) {
            await ctx.db.patch("importJobs", job._id, { mode: "links" });
          }
        }
      },
    }),
});
