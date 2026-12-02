import { v } from "convex/values";
import { type QueryCtx, query } from "./_generated/server";
import { readCardEntitlement } from "./billing/polar";
import { readCardAllowance, readFreeCardAllowance } from "./card/quota";
import {
  readMinimumAppVersions,
  readSignupsPaused,
  readWorkosClientId,
} from "./env";
import { getSessionProfile } from "./securitySessions";
import type { MinimumAppVersions } from "./shared/appVersions";

const sessionUserFields = {
  _id: v.string(),
  email: v.string(),
  emailVerified: v.boolean(),
  name: v.optional(v.union(v.string(), v.null())),
  image: v.optional(v.union(v.string(), v.null())),
};

export const getAuthUserHandler = async (ctx: QueryCtx) =>
  (await getSessionProfile(ctx))?.user ?? null;

export const getAuthUser = query({
  args: {},
  returns: v.union(v.object(sessionUserFields), v.null()),
  handler: getAuthUserHandler,
});

export interface PublicAuthMode {
  accountChangesPaused: boolean;
  authKitClientId?: string;
  minimumAppVersions: MinimumAppVersions;
  primary: "workos";
  signupsDisabled: boolean;
}

// Published mobile clients still read this to start hosted AuthKit. Released
// Apple and Android builds decode `accountChangesPaused` as a required field,
// so it stays in the response, always false, until those builds are retired.
// The Apple and Android apps compare their version with `minimumAppVersions`
// and show an "Update Teak" screen when they're older.
export const getAuthMode = query({
  args: {},
  returns: v.object({
    primary: v.literal("workos"),
    signupsDisabled: v.boolean(),
    accountChangesPaused: v.boolean(),
    authKitClientId: v.optional(v.string()),
    minimumAppVersions: v.object({ android: v.string(), apple: v.string() }),
  }),
  handler: (): PublicAuthMode => ({
    primary: "workos",
    signupsDisabled: readSignupsPaused(),
    accountChangesPaused: false,
    ...(readWorkosClientId() ? { authKitClientId: readWorkosClientId() } : {}),
    minimumAppVersions: readMinimumAppVersions(),
  }),
});

export const getCurrentUserHandler = async (ctx: QueryCtx) => {
  const profile = await getSessionProfile(ctx);
  if (!profile) {
    return null;
  }
  const { canCreateCard, cardCount, hasPremium } = await readCardAllowance(
    ctx,
    profile.teakUserId
  );
  return { ...profile.user, hasPremium, cardCount, canCreateCard };
};

export const getCurrentUser = query({
  args: {},
  returns: v.union(
    v.object({
      ...sessionUserFields,
      hasPremium: v.boolean(),
      cardCount: v.number(),
      canCreateCard: v.boolean(),
    }),
    v.null()
  ),
  handler: getCurrentUserHandler,
});

export const getCardCreationStatusHandler = async (ctx: QueryCtx) => {
  const profile = await getSessionProfile(ctx);
  if (!profile) {
    return null;
  }
  const { teakUserId: userId } = profile;

  // Premium accounts skip the card count, so their status doesn't re-run
  // with every card they save.
  if (await readCardEntitlement(ctx, userId)) {
    return { hasPremium: true, canCreateCard: true };
  }
  const { canCreateCard } = await readFreeCardAllowance(ctx, userId);
  return { hasPremium: false, canCreateCard };
};

export const getCardCreationStatus = query({
  args: {},
  returns: v.union(
    v.object({ hasPremium: v.boolean(), canCreateCard: v.boolean() }),
    v.null()
  ),
  handler: getCardCreationStatusHandler,
});
