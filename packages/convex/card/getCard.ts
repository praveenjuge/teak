import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { type QueryCtx, query } from "../_generated/server";
import { getSessionUser, type TeakUserId } from "../securitySessions";
import { cardReturnValidator } from "./getCards";
import { finishCardDetail } from "./queryUtils";

export const getCardForUserHandler = async (
  ctx: Pick<QueryCtx, "db">,
  userId: TeakUserId,
  cardId: Id<"cards">
) => {
  const card = await ctx.db.get("cards", cardId);
  if (!card || card.userId !== userId) {
    return null;
  }
  return finishCardDetail(ctx, card);
};

export const getCard = query({
  args: {
    id: v.id("cards"),
  },
  returns: v.union(v.null(), cardReturnValidator),
  handler: async (ctx, { id }) => {
    const user = await getSessionUser(ctx);
    if (!user) {
      return null;
    }

    return getCardForUserHandler(ctx, user.teakUserId, id);
  },
});

export const getCardByUrlId = query({
  args: {
    id: v.string(),
  },
  returns: v.union(v.null(), cardReturnValidator),
  handler: async (ctx, { id }) => {
    const user = await getSessionUser(ctx);
    if (!user) {
      return null;
    }

    // A URL can hold anything; only a well-formed card id is looked up.
    const cardId = ctx.db.normalizeId("cards", id.trim());
    if (!cardId) {
      return null;
    }
    return await getCardForUserHandler(ctx, user.teakUserId, cardId);
  },
});
