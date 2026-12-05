import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
} from "../_generated/server";
import { accountMovedToCloudflare } from "../accountDeletion/gate";
import { deleteCardForever } from "./deleteCard";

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

/**
 * One page of cards trashed before `olderThan`, oldest first. The caller
 * carries `cursor` to the next call, so cards left behind (a moved account's,
 * which teak-api empties itself, or one whose delete failed) never hold back
 * the cards trashed after them.
 */
export const getCardsPendingCleanup = internalQuery({
  args: {
    olderThan: v.number(),
    limit: v.number(),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({
    cards: v.array(v.object({ _id: v.id("cards") })),
    cursor: v.string(),
    done: v.boolean(),
  }),
  handler: async (ctx, { olderThan, limit, cursor }) => {
    const page = await ctx.db
      .query("cards")
      .withIndex("by_isDeleted_deletedAt", (q) =>
        q.eq("isDeleted", true).gte("deletedAt", 0).lt("deletedAt", olderThan)
      )
      .paginate({ cursor, numItems: limit });
    const movedOwner = createAccountMovedGate(ctx);
    const cards: { _id: Id<"cards"> }[] = [];
    for (const card of page.page) {
      if (!(await movedOwner(card.userId))) {
        cards.push({ _id: card._id });
      }
    }
    return { cards, cursor: page.continueCursor, done: page.isDone };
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
