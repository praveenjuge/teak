import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import {
  type ActionCtx,
  internalMutation,
  type QueryCtx,
} from "./_generated/server";
import { readOldBuildsMustUpdate } from "./env";
import { UPDATE_REQUIRED_ERROR } from "./movedAccount";

// Tells Teak 1.0.97 and older to update, whichever backend their account is
// on. Those builds call Convex's public functions over its WebSocket; the web
// app and 1.0.98 and later call the same functions through the app API
// (`appApi/http.ts`), with the same AuthKit token, and a function can't tell
// which way it was called. A session can: an app session is one app install
// or browser sign-in, and keeps its ID across token refreshes and app
// updates. So the app API records each session it serves before it runs the
// call, and with OLD_BUILDS_MUST_UPDATE on, owner resolution refuses a
// session it has never seen (`workos/identity.ts`). An old build updated to
// 1.0.99 keeps its session and is recorded on its first call.

/** The most session IDs one isolate remembers having recorded. */
const RECORDED_CACHE_LIMIT = 5000;
const recordedHere = new Set<string>();

const findSession = (ctx: Pick<QueryCtx, "db">, sessionId: string) =>
  ctx.db
    .query("appApiSessions")
    .withIndex("by_sessionId", (q) => q.eq("sessionId", sessionId))
    .first();

export const recordAppApiSession = internalMutation({
  args: { sessionId: v.string() },
  returns: v.null(),
  handler: async (ctx, { sessionId }) => {
    if (!(await findSession(ctx, sessionId))) {
      await ctx.db.insert("appApiSessions", {
        sessionId,
        firstSeenAt: Date.now(),
      });
    }
    return null;
  },
});

/**
 * Records the caller's session as one the app API serves, before the app
 * API runs its call. Only while OLD_BUILDS_MUST_UPDATE is on, and once per
 * session per isolate; a token that isn't a session's records nothing.
 */
export const rememberAppApiSession = async (
  ctx: Pick<ActionCtx, "runMutation">,
  readSessionId: () => Promise<string | null>
): Promise<void> => {
  if (!readOldBuildsMustUpdate()) {
    return;
  }
  const sessionId = await readSessionId();
  if (!sessionId || recordedHere.has(sessionId)) {
    return;
  }
  await ctx.runMutation(internal.appApiSessions.recordAppApiSession, {
    sessionId,
  });
  if (recordedHere.size >= RECORDED_CACHE_LIMIT) {
    recordedHere.clear();
  }
  recordedHere.add(sessionId);
};

/**
 * Refuses a signed-in session the app API has never served: an old build on
 * Convex's WebSocket. Owner resolution runs it for session calls.
 */
export const refuseOldBuildSession = async (
  ctx: Pick<QueryCtx, "db">,
  sessionId: string
): Promise<void> => {
  if (readOldBuildsMustUpdate() && !(await findSession(ctx, sessionId))) {
    throw new ConvexError(UPDATE_REQUIRED_ERROR);
  }
};
