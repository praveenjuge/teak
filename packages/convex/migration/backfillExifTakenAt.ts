import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalMutation } from "../_generated/server";
import { createAccountDeletionGate } from "../accountDeletion/gate";
import { isCardRunInFlight, queueCardProcessing } from "../card/processingRuns";
import { backfillArgs, backfillReturns, runBackfillPage } from "./runner";

// `exif.takenAt` goes in two steps. Photos processed before `takenAtClock`
// existed have only `takenAt`, and when the camera recorded an offset the
// offset wasn't stored, so their clock time can't be worked out from the
// card. `rereadLegacyExif` runs their processing again, which reads the EXIF
// from the stored file and writes `takenAtClock`. `unsetExifTakenAt` then
// clears `takenAt` everywhere, so the schema can drop it. Rows of an account
// being deleted are left to that deletion, which owns them.

const legacyTakenAt = (exif: { takenAt?: number; takenAtClock?: number }) =>
  exif.takenAt !== undefined && exif.takenAtClock === undefined;

const rereadTotals = v.object({
  examined: v.number(),
  runsToQueue: v.number(),
  inFlight: v.number(),
  cannotReread: v.number(),
  skippedDeletingAccounts: v.number(),
});
const rereadPage = backfillReturns(rereadTotals);

/**
 * Queues a processing run, the same one Refresh starts, for each photo that
 * has `takenAt` without `takenAtClock`. Its renderables step reads the
 * file's EXIF again. A card whose run is already going is counted in
 * `inFlight` and left alone: run this again once it ends. A photo in Trash
 * or with no stored file is counted in `cannotReread`.
 */
export const rereadLegacyExif = internalMutation({
  args: backfillArgs(rereadTotals),
  returns: rereadPage,
  handler: (ctx, args): Promise<typeof rereadPage.type> =>
    runBackfillPage(ctx, args, {
      batchSize: { default: 50, max: 100 },
      empty: () => ({
        examined: 0,
        runsToQueue: 0,
        inFlight: 0,
        cannotReread: 0,
        skippedDeletingAccounts: 0,
      }),
      name: "rereadLegacyExif",
      read: (cursor, numItems) =>
        ctx.db.query("cards").paginate({ cursor, numItems }),
      self: internal.migration.backfillExifTakenAt.rereadLegacyExif,
      visit: async (cards, batch, dryRun) => {
        const accountDeleting = createAccountDeletionGate(ctx);
        for (const card of cards) {
          batch.examined += 1;
          const exif = card.fileMetadata?.exif;
          if (!(exif && legacyTakenAt(exif))) {
            continue;
          }
          if (await accountDeleting(card.userId)) {
            batch.skippedDeletingAccounts += 1;
            continue;
          }
          if (card.type !== "image" || !card.fileKey || card.isDeleted) {
            batch.cannotReread += 1;
            continue;
          }
          if (await isCardRunInFlight(ctx, card)) {
            batch.inFlight += 1;
            continue;
          }
          batch.runsToQueue += 1;
          if (!dryRun) {
            await queueCardProcessing(ctx, card._id, {
              refresh: true,
              reset: true,
            });
          }
        }
      },
    }),
});

const unsetTotals = v.object({
  examined: v.number(),
  takenAtToUnset: v.number(),
  withoutClock: v.number(),
  skippedDeletingAccounts: v.number(),
});
const unsetPage = backfillReturns(unsetTotals);

/**
 * Unsets `exif.takenAt` on every card. `withoutClock` counts the photos
 * that then have no Taken time; after `rereadLegacyExif` it should be 0.
 * It writes through the raw database: no card trigger runs and `updatedAt`
 * stays as it is.
 */
export const unsetExifTakenAt = internalMutation({
  args: backfillArgs(unsetTotals),
  returns: unsetPage,
  handler: (ctx, args): Promise<typeof unsetPage.type> =>
    runBackfillPage(ctx, args, {
      empty: () => ({
        examined: 0,
        takenAtToUnset: 0,
        withoutClock: 0,
        skippedDeletingAccounts: 0,
      }),
      name: "unsetExifTakenAt",
      read: (cursor, numItems) =>
        ctx.db.query("cards").paginate({ cursor, numItems }),
      self: internal.migration.backfillExifTakenAt.unsetExifTakenAt,
      visit: async (cards, batch, dryRun) => {
        const accountDeleting = createAccountDeletionGate(ctx);
        for (const card of cards) {
          batch.examined += 1;
          const fileMetadata = card.fileMetadata;
          const exif = fileMetadata?.exif;
          if (!(fileMetadata && exif) || exif.takenAt === undefined) {
            continue;
          }
          if (await accountDeleting(card.userId)) {
            batch.skippedDeletingAccounts += 1;
            continue;
          }
          batch.takenAtToUnset += 1;
          if (exif.takenAtClock === undefined) {
            batch.withoutClock += 1;
          }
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
