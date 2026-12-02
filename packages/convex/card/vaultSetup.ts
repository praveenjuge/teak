import { v } from "convex/values";
import { query } from "../_generated/server";
import { getSessionUser } from "../securitySessions";

export const getVaultSetup = query({
  args: {},
  returns: v.union(
    v.null(),
    // `status` tells a client that isn't pushed updates to read again until
    // the setup finishes and this answer turns null.
    v.object({ startedAt: v.number(), status: v.literal("running") })
  ),
  handler: async (ctx) => {
    const user = await getSessionUser(ctx);
    if (!user) {
      return null;
    }
    const row = await ctx.db
      .query("vaultSetups")
      .withIndex("by_userId", (q) => q.eq("userId", user.teakUserId))
      .first();
    return row
      ? { startedAt: row.startedAt, status: "running" as const }
      : null;
  },
});
