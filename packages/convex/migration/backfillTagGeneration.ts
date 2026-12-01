import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalMutation } from "../_generated/server";
import { backfillArgs, backfillReturns, runBackfillPage } from "./runner";

const totalsValidator = v.object({
  examined: v.number(),
  statesToUpdate: v.number(),
});

const pageReturns = backfillReturns(totalsValidator);

/**
 * Gives every card search tag sync state written before `tagGeneration` its
 * chain's `generation`, the value `state.tagGeneration ?? state.generation`
 * in `card/onCardChanged.ts` already reads. Once it has run in production the
 * fallback can go.
 */
export const backfillTagGeneration = internalMutation({
  args: backfillArgs(totalsValidator),
  returns: pageReturns,
  handler: (ctx, args): Promise<typeof pageReturns.type> =>
    runBackfillPage(ctx, args, {
      empty: () => ({ examined: 0, statesToUpdate: 0 }),
      name: "backfillTagGeneration",
      read: (cursor, numItems) =>
        ctx.db.query("cardSearchTagSyncStates").paginate({ cursor, numItems }),
      self: internal.migration.backfillTagGeneration.backfillTagGeneration,
      visit: async (states, batch, dryRun) => {
        for (const state of states) {
          batch.examined += 1;
          if (state.tagGeneration !== undefined) {
            continue;
          }
          batch.statesToUpdate += 1;
          if (!dryRun) {
            await ctx.db.patch("cardSearchTagSyncStates", state._id, {
              tagGeneration: state.generation,
            });
          }
        }
      },
    }),
});
