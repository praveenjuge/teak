import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import { accountDeletionOwnsRows } from "./accountDeletion/gate";
import { queueCardProcessing } from "./card/processingRuns";
import { userVectorNamespace } from "./embedding/userVectors";
import { getR2KeyPrefix } from "./storage/r2Keys";

/**
 * Marks one account as moved to Cloudflare, or back on Convex when `moved` is
 * false. teak-api's move job (apps/api-worker, src/router/move.ts) calls it
 * through the workflow RPC gateway while it holds the account, before it
 * copies it, and takes it back when the move rolls back.
 */
export const setMovedToCloudflare = internalMutation({
  args: { teakUserId: v.string(), moved: v.boolean() },
  returns: v.object({
    teakUserId: v.string(),
    movedToCloudflareAt: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, { teakUserId, moved }) => {
    const row = await ctx.db
      .query("users")
      .withIndex("by_teakUserId", (q) => q.eq("teakUserId", teakUserId))
      .unique();
    if (!row) {
      throw new Error(`No Teak user ${teakUserId}`);
    }
    // A repeated mark keeps the first time the account moved.
    const movedToCloudflareAt = moved
      ? (row.movedToCloudflareAt ?? Date.now())
      : undefined;
    if (movedToCloudflareAt !== row.movedToCloudflareAt) {
      await ctx.db.patch("users", row._id, { movedToCloudflareAt });
    }
    return { teakUserId, movedToCloudflareAt: movedToCloudflareAt ?? null };
  },
});

// teak-api's routing table and move job read these through the workflow RPC
// gateway (apps/api-worker, src/router).

/**
 * The Convex owner of a WorkOS user, if any: teak-api asks before it makes an
 * account, so it never makes a second one for someone Convex serves.
 */
export const findAccount = internalQuery({
  args: { workosUserId: v.string() },
  returns: v.union(
    v.object({ teakUserId: v.string(), moved: v.boolean() }),
    v.null()
  ),
  handler: async (ctx, { workosUserId }) => {
    const row = await ctx.db
      .query("users")
      .withIndex("by_workosUserId", (q) => q.eq("workosUserId", workosUserId))
      .first();
    return row?.teakUserId
      ? {
          teakUserId: row.teakUserId,
          moved: row.movedToCloudflareAt !== undefined,
        }
      : null;
  },
});

/** One page of every account, for the routing table's backfill. */
export const listAccountsPage = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  returns: v.object({
    accounts: v.array(
      v.object({
        teakUserId: v.string(),
        workosUserId: v.union(v.string(), v.null()),
        moved: v.boolean(),
      })
    ),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, { paginationOpts }) => {
    const page = await ctx.db.query("users").paginate(paginationOpts);
    return {
      accounts: page.page
        .filter((row) => row.teakUserId)
        .map((row) => ({
          teakUserId: row.teakUserId,
          workosUserId: row.workosUserId ?? null,
          moved: row.movedToCloudflareAt !== undefined,
        })),
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

/**
 * What the move job checks against teak-api before it moves an account: that
 * the account is here, and where its stored objects and vectors live, which
 * both backends must name the same way to share them.
 */
export const moveFacts = internalQuery({
  args: { teakUserId: v.string() },
  returns: v.union(
    v.object({
      filesKeyPrefix: v.string(),
      moved: v.boolean(),
      vectorNamespace: v.union(v.string(), v.null()),
      workosUserId: v.union(v.string(), v.null()),
    }),
    v.null()
  ),
  handler: async (ctx, { teakUserId }) => {
    const row = await ctx.db
      .query("users")
      .withIndex("by_teakUserId", (q) => q.eq("teakUserId", teakUserId))
      .unique();
    if (!row) {
      return null;
    }
    return {
      filesKeyPrefix: getR2KeyPrefix(),
      moved: row.movedToCloudflareAt !== undefined,
      vectorNamespace: userVectorNamespace(teakUserId),
      workosUserId: row.workosUserId ?? null,
    };
  },
});

/** The most cards one restart call takes. */
export const MAX_RESTART_CARDS = 100;

/**
 * After a move rolled back: starts over each named card of the account whose
 * processing is still unfinished here (a stage pending or in progress). While
 * Convex was fenced its background work stood down, so a run that reached
 * one of these cards then left it half done. teak-api names the cards its
 * copy found unfinished; each is checked again here. Answers the cards it
 * restarted. Nothing restarts while the account is still fenced or deleting.
 */
export const restartUnfinishedCards = internalMutation({
  args: { teakUserId: v.string(), cardIds: v.array(v.string()) },
  returns: v.array(v.id("cards")),
  handler: async (ctx, { teakUserId, cardIds }) => {
    if (cardIds.length > MAX_RESTART_CARDS) {
      throw new Error(`At most ${MAX_RESTART_CARDS} cards per call`);
    }
    if (await accountDeletionOwnsRows(ctx, teakUserId)) {
      return [];
    }
    const restarted: Id<"cards">[] = [];
    for (const raw of cardIds) {
      const cardId = ctx.db.normalizeId("cards", raw);
      const card = cardId ? await ctx.db.get("cards", cardId) : null;
      const unfinished = Object.values(card?.processingStatus ?? {}).some(
        (stage) =>
          stage?.status === "pending" || stage?.status === "in_progress"
      );
      if (
        card &&
        card.userId === teakUserId &&
        card.isDeleted !== true &&
        unfinished &&
        (await queueCardProcessing(ctx, card._id))
      ) {
        restarted.push(card._id);
      }
    }
    return restarted;
  },
});
