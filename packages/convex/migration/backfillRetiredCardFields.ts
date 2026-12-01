import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalMutation } from "../_generated/server";
import { backfillArgs, backfillReturns, runBackfillPage } from "./runner";

const totalsValidator = v.object({
  examined: v.number(),
  cardsToClear: v.number(),
  missingSavedAt: v.number(),
});

const pageReturns = backfillReturns(totalsValidator);

/**
 * Unsets the card fields nothing reads or writes any more
 * (`.agents/records/sunset.md`): `placeholderHash`, `derivativeVersion`,
 * `derivativeCheckedAt` and the stored `aiTranscript`, whose text lives in
 * `cardTextContents`. It also counts cards without `savedAt`, which must be
 * zero before that field can become required. It writes through the raw
 * database, so no card trigger runs and `updatedAt` stays as it is.
 */
export const backfillRetiredCardFields = internalMutation({
  args: backfillArgs(totalsValidator),
  returns: pageReturns,
  handler: (ctx, args): Promise<typeof pageReturns.type> =>
    runBackfillPage(ctx, args, {
      empty: () => ({ examined: 0, cardsToClear: 0, missingSavedAt: 0 }),
      name: "backfillRetiredCardFields",
      read: (cursor, numItems) =>
        ctx.db.query("cards").paginate({ cursor, numItems }),
      self: internal.migration.backfillRetiredCardFields
        .backfillRetiredCardFields,
      visit: async (cards, batch, dryRun) => {
        for (const card of cards) {
          batch.examined += 1;
          if (card.savedAt === undefined) {
            batch.missingSavedAt += 1;
          }
          if (
            card.placeholderHash === undefined &&
            card.derivativeVersion === undefined &&
            card.derivativeCheckedAt === undefined &&
            card.aiTranscript === undefined
          ) {
            continue;
          }
          batch.cardsToClear += 1;
          if (!dryRun) {
            await ctx.db.patch("cards", card._id, {
              placeholderHash: undefined,
              derivativeVersion: undefined,
              derivativeCheckedAt: undefined,
              aiTranscript: undefined,
            });
          }
        }
      },
    }),
});
