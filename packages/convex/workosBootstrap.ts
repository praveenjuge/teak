import type { FunctionReturnType } from "convex/server";
import { type ObjectType, v } from "convex/values";
import { internal } from "./_generated/api";
import { type MutationCtx, mutation } from "./_generated/server";
import { isUpdateRequiredError } from "./movedAccount";
import { getWorkosBootstrapIdentity } from "./securitySessions";
import { isStorableEmail, normalizeIdentityEmail } from "./shared/workosIds";
import { signupContextArgs } from "./workos/users";

export const bootstrapResult = v.union(
  v.object({ status: v.literal("ok"), teakUserId: v.string() }),
  v.object({ status: v.literal("verify_email") }),
  v.object({ status: v.literal("frozen") }),
  v.object({ status: v.literal("quarantined"), reason: v.string() })
);

type SignupContext = ObjectType<typeof signupContextArgs>;

const bootstrap = async (
  ctx: MutationCtx,
  signup: SignupContext
): Promise<typeof bootstrapResult.type> => {
  const identity = await getWorkosBootstrapIdentity(ctx);
  if (!identity) {
    return { status: "quarantined" as const, reason: "invalid_session" };
  }
  if (!identity.emailVerified) {
    return { status: "verify_email" as const };
  }
  const email = normalizeIdentityEmail(identity.email ?? "");
  if (!isStorableEmail(email)) {
    return { status: "quarantined" as const, reason: "invalid_profile" };
  }
  const linked: FunctionReturnType<
    typeof internal.workos.users.linkWorkosUser
  > = await ctx.runMutation(internal.workos.users.linkWorkosUser, {
    workosUserId: identity.workosUserId,
    email,
    ...(identity.name ? { name: identity.name } : {}),
    ...signup,
  });
  if (linked.status === "quarantined") {
    return linked.reason === "signups_frozen"
      ? { status: "frozen" as const }
      : linked;
  }
  let resolved: FunctionReturnType<
    typeof internal.workos.identity.resolveWorkosOwner
  >;
  try {
    resolved = await ctx.runQuery(internal.workos.identity.resolveWorkosOwner, {
      sessionId: identity.sessionId,
      workosUserId: identity.workosUserId,
      verification: { kind: "session", emailVerified: identity.emailVerified },
    });
  } catch (error) {
    // A moved account, or an old build's session (`appApiSessions.ts`),
    // signs in without a write, so a build too old for its own update screen
    // opens its library, where every call answers "Update Teak". Those
    // builds show any failed sign-in as "Unable to open your vault" instead
    // of the server's words.
    if (isUpdateRequiredError(error)) {
      return { status: "ok" as const, teakUserId: linked.teakUserId };
    }
    throw error;
  }
  return resolved.status === "ok"
    ? resolved
    : { status: "quarantined" as const, reason: resolved.reason };
};

/** Links or creates the signed-in owner. Takes no arguments, as every app sent. */
export const ensureUser = mutation({
  args: {},
  returns: bootstrapResult,
  handler: (ctx) => bootstrap(ctx, {}),
});

/**
 * `ensureUser` that also says where a new account signed up, for its
 * `user_signed_up`. A separate function, not new `ensureUser` arguments,
 * because the backend and the apps deploy in either order: a backend that
 * predates it answers "Could not find public function", and the app falls
 * back to `ensureUser`, where old arguments would have been refused.
 */
export const ensureUserWithSignup = mutation({
  args: signupContextArgs,
  returns: bootstrapResult,
  handler: (ctx, signup) => bootstrap(ctx, signup),
});
