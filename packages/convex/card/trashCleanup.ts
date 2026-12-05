import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
} from "../_generated/server";
import { accountMovedToCloudflare } from "../accountDeletion/gate";
import { deleteCardForever } from "./deleteCard";

const MOVED_SCAN_FACTOR = 10;

const createAccountMovedGate = (ctx: QueryCtx) => {
  const moved = new Map<string, Promise<boolean>>();
  return (userId: string): Promise<boolean> => {
    let result = moved.get(userId);
    if (!result) {
      result = accountMovedToCloudflare(ctx, userId);
      moved.set(userId, result);
    }
    return result;
  };
};

export const getCardsPendingCleanup = internalQuery({
  args: {
    olderThan: v.number(),
    limit: v.number(),
  },
  returns: v.array(
    v.object({
      _id: v.id("cards"),
    })
  ),
  handler: async (ctx, { olderThan, limit }) => {
    // A moved account's cards stay (teak-api empties its own Trash), so they
    // are passed over, reading at most `limit * MOVED_SCAN_FACTOR` cards.
    const movedOwner = createAccountMovedGate(ctx);
    const found: { _id: Id<"cards"> }[] = [];
    let scanned = 0;
    for await (const card of ctx.db
      .query("cards")
      .withIndex("by_isDeleted_deletedAt", (q) =>
        q.eq("isDeleted", true).gte("deletedAt", 0).lt("deletedAt", olderThan)
      )) {
      scanned += 1;
      if (!(await movedOwner(card.userId))) {
        found.push({ _id: card._id });
      }
      if (found.length >= limit || scanned >= limit * MOVED_SCAN_FACTOR) {
        break;
      }
    }
    return found;
  },
});

export const cleanupDeletedCard = internalMutation({
  args: {
    cardId: v.id("cards"),
    cutoff: v.number(),
  },
  returns: v.object({
    deleted: v.boolean(),
  }),
  handler: async (ctx, { cardId, cutoff }) => {
    const card = await ctx.db.get("cards", cardId);
    if (!card) {
      return { deleted: false };
    }

    const deletedAt =
      typeof card.deletedAt === "number" ? card.deletedAt : null;
    const isEligible =
      card.isDeleted === true && deletedAt !== null && deletedAt < cutoff;

    if (!isEligible || (await accountMovedToCloudflare(ctx, card.userId))) {
      return { deleted: false };
    }

    await deleteCardForever(ctx, card);
    return { deleted: true };
  },
});
