import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";

/**
 * Accounts that moved to teak-api on Cloudflare. Once an account moves, the
 * edge proxy sends the web app and Teak 1.0.99 and later to teak-api, so the
 * only calls that still reach Convex for it come from builds that talk to
 * Convex directly: 1.0.97 and older, which have no update screen. Every call
 * for a moved account fails with this error, and those builds show an
 * unknown code's message as written, so it is plain English.
 */
export const UPDATE_REQUIRED_CODE = "UPDATE_REQUIRED";

export const UPDATE_REQUIRED_ERROR = {
  code: UPDATE_REQUIRED_CODE,
  message:
    "This version of Teak can no longer sync. Update Teak from the App Store or Google Play to keep using it.",
} as const;

/** True for the error `refuseMovedAccount` throws, however it travelled. */
export const isUpdateRequiredError = (error: unknown): boolean =>
  error instanceof ConvexError &&
  (error.data as { code?: unknown } | null)?.code === UPDATE_REQUIRED_CODE;

/**
 * Refuses a moved account. Owner resolution (`workos/identity.ts`) runs it on
 * the owner row it already read, so every signed-in, API key, Connect and
 * stored-owner call pays nothing extra for it, and nothing writes to a moved
 * account. Sign-in alone answers "ok" without a write (`workosBootstrap.ts`),
 * so an old build gets past it to a library that says "Update Teak".
 */
export const refuseMovedAccount = (row: Doc<"users">): void => {
  if (row.movedToCloudflareAt !== undefined) {
    throw new ConvexError(UPDATE_REQUIRED_ERROR);
  }
};

/**
 * Marks one account as moved to Cloudflare, or back on Convex when `moved` is
 * false (the move job's rollback). The Stage C move job calls it once the
 * account's copy is checked and the router points the account at teak-api;
 * add it to `workflows/rpcAllowlist.ts` when that job calls it.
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
