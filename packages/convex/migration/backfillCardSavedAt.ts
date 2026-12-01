import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { createAccountDeletionGate } from "../accountDeletion/gate";
import { backfillArgs, backfillReturns, runBackfillPage } from "./runner";

// Gives every folder, tag and search row its card's `savedAt`, so
// `cardSavedAt` can become required and readers stop falling back to
// `cardCreatedAt`. A row whose card is gone keeps its `cardCreatedAt` as the
// date; the card's own deletion removes it. Rows of an account being deleted
// are left to that deletion.

const totals = v.object({
  examined: v.number(),
  rowsToFill: v.number(),
  skippedDeletingAccounts: v.number(),
});
const pageReturns = backfillReturns(totals);

type RowTable = "folderCards" | "cardSearchTags" | "cardSearchDocuments";
type Row = Doc<RowTable>;

const visitRows =
  (ctx: MutationCtx, table: RowTable) =>
  async (
    rows: Row[],
    batch: typeof totals.type,
    dryRun: boolean
  ): Promise<undefined> => {
    const accountDeleting = createAccountDeletionGate(ctx);
    for (const row of rows) {
      batch.examined += 1;
      if (row.cardSavedAt !== undefined) {
        continue;
      }
      if (await accountDeleting(row.userId)) {
        batch.skippedDeletingAccounts += 1;
        continue;
      }
      batch.rowsToFill += 1;
      if (dryRun) {
        continue;
      }
      const card = await ctx.db.get("cards", row.cardId as Id<"cards">);
      await ctx.db.patch(table, row._id as never, {
        cardSavedAt: card?.savedAt ?? row.cardCreatedAt,
      });
    }
  };

const empty = () => ({
  examined: 0,
  rowsToFill: 0,
  skippedDeletingAccounts: 0,
});

export const fillFolderCardSavedAt = internalMutation({
  args: backfillArgs(totals),
  returns: pageReturns,
  handler: (ctx, args): Promise<typeof pageReturns.type> =>
    runBackfillPage(ctx, args, {
      empty,
      name: "fillFolderCardSavedAt",
      read: (cursor, numItems) =>
        ctx.db.query("folderCards").paginate({ cursor, numItems }),
      self: internal.migration.backfillCardSavedAt.fillFolderCardSavedAt,
      visit: visitRows(ctx, "folderCards"),
    }),
});

export const fillSearchTagSavedAt = internalMutation({
  args: backfillArgs(totals),
  returns: pageReturns,
  handler: (ctx, args): Promise<typeof pageReturns.type> =>
    runBackfillPage(ctx, args, {
      empty,
      name: "fillSearchTagSavedAt",
      read: (cursor, numItems) =>
        ctx.db.query("cardSearchTags").paginate({ cursor, numItems }),
      self: internal.migration.backfillCardSavedAt.fillSearchTagSavedAt,
      visit: visitRows(ctx, "cardSearchTags"),
    }),
});

export const fillSearchDocumentSavedAt = internalMutation({
  args: backfillArgs(totals),
  returns: pageReturns,
  handler: (ctx, args): Promise<typeof pageReturns.type> =>
    runBackfillPage(ctx, args, {
      empty,
      name: "fillSearchDocumentSavedAt",
      read: (cursor, numItems) =>
        ctx.db.query("cardSearchDocuments").paginate({ cursor, numItems }),
      self: internal.migration.backfillCardSavedAt.fillSearchDocumentSavedAt,
      visit: visitRows(ctx, "cardSearchDocuments"),
    }),
});
