import {
  SIGNUP_PLATFORMS,
  signupMethodFromWorkos,
} from "@teak/convex/shared/analytics";
import { appApiPath } from "@teak/convex/shared/appApiContract";
import {
  isStorableEmail,
  normalizeIdentityEmail,
  WORKOS_USER_ID,
  workosDisplayName,
} from "@teak/convex/shared/workosIds";
import { ACCOUNT_RETRY_AFTER_SECONDS } from "@teak/files-protocol";
import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { copySourceConfig } from "../copy/run";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { accounts, users } from "../global/schema";
import {
  appAnswer,
  appFailure,
  parseAppArgs,
  type ReadResponse,
} from "../reads/appApi";
import type { GlobalDb } from "../reads/context";
import { notServedBody } from "../reads/serve";
import { resolveSessionOwner } from "../reads/session";
import { registerAccount, routeAccount } from "../router/accounts";
import { findConvexAccount } from "../router/convex";
import { vaultFor } from "../vault/userVault";
import { servesAllWrites } from "../writeAccess";
import { newDocumentId } from "../writes/store";
import { copyFirstVisit, takesV1CredentialsViaConvex } from "./v1Caller";

// Sign-in's `workosBootstrap:ensureUser` and `ensureUserWithSignup`
// (`workosBootstrap.ts`, `workos/users.ts`): link the signed-in WorkOS user
// to the Teak owner that carries its ID, or make a new owner while sign-ups
// are open, then answer whether the session may use it. The owner is a D1
// `users` row; a new account's vault starts its setup (`startVaultSetup`)
// and queues its `user_signed_up` event and its onboarding cards, which the
// Core Worker stores files for (src/background/onboarding.ts).

export type BootstrapResult =
  | { status: "ok"; teakUserId: string }
  | { status: "verify_email" }
  | { status: "frozen" }
  | { status: "quarantined"; reason: string };

/** `signupContextArgs`. */
export const signupArgs = z.strictObject({
  authMethod: z.string().optional(),
  platform: z.enum(SIGNUP_PLATFORMS).optional(),
});
export type SignupContext = z.infer<typeof signupArgs>;

/** What a new account's vault is set up with (`UserVault.setUpNewAccount`). */
export interface NewAccount {
  email: string;
  method?: string;
  platform?: string;
  teakUserId: string;
}

const EMAIL_HOLDER_ROWS = 20;

const hasControls = (value: string) =>
  [...value].some(
    (character) =>
      character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127
  );
const validId = (id: string) =>
  id.length > 0 && id.length <= 256 && !/\s/.test(id) && !hasControls(id);

/** `emailHeldByLiveOwner`: a deleted account doesn't keep its address. */
const emailHeldByLiveOwner = async (db: GlobalDb, email: string) => {
  const holders = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .orderBy(desc(users.creationTime))
    .limit(EMAIL_HOLDER_ROWS);
  return holders.some(
    (holder) => holder.deletedAt === null && holder.workosDeletedAt === null
  );
};

type UserRow = typeof users.$inferSelect;

/** `syncOwnerFromClaims`: the signed claims are the newest profile. */
const syncOwner = async (
  db: GlobalDb,
  owner: UserRow,
  email: string,
  name: string | undefined
) => {
  if (
    owner.deletedAt !== null ||
    owner.workosDeletedAt !== null ||
    owner.deletionStartedAt !== null
  ) {
    return;
  }
  const patch: Partial<Pick<UserRow, "email" | "emailVerified" | "name">> = {};
  if (!owner.emailVerified) {
    patch.emailVerified = true;
  }
  if ((owner.name ?? undefined) !== name) {
    patch.name = name ?? null;
  }
  if (
    owner.email !== email &&
    isStorableEmail(email) &&
    !(await emailHeldByLiveOwner(db, email))
  ) {
    patch.email = email;
  }
  if (Object.keys(patch).length) {
    await db.update(users).set(patch).where(eq(users.id, owner.id));
  }
};

/**
 * `linkWorkosUser`: the owner for this WorkOS user, made when there is none.
 * A new account is answered with `created`, for its vault to be set up.
 */
const linkWorkosUser = async (
  db: GlobalDb,
  args: {
    email: string;
    name?: string;
    now: number;
    signupsPaused: boolean;
    workosUserId: string;
  }
): Promise<
  | { status: "linked"; created: boolean; teakUserId: string }
  | { status: "quarantined"; reason: "workos_deleted_user" | "signups_frozen" }
> => {
  const email = normalizeIdentityEmail(args.email);
  if (
    !(validId(args.workosUserId) && email) ||
    email.length > 320 ||
    hasControls(email)
  ) {
    throw new Error("Invalid WorkOS linking input");
  }
  const [linked] = await db
    .select()
    .from(users)
    .where(eq(users.workosUserId, args.workosUserId))
    .limit(1);
  if (linked && linked.workosDeletedAt !== null) {
    return { status: "quarantined", reason: "workos_deleted_user" };
  }
  if (linked) {
    await syncOwner(db, linked, email, args.name);
    return { status: "linked", created: false, teakUserId: linked.teakUserId };
  }
  if (args.signupsPaused) {
    return { status: "quarantined", reason: "signups_frozen" };
  }
  if (!(WORKOS_USER_ID.test(args.workosUserId) && isStorableEmail(email))) {
    throw new Error("Invalid WorkOS creation input");
  }
  const id = newDocumentId();
  const teakUserId = `teak_${id}`;
  const [collision] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.teakUserId, teakUserId))
    .limit(1);
  if (collision) {
    throw new Error("Permanent Teak owner collision");
  }
  // The owner and its routing row land together: an account born here is
  // teak-api's from its first request (src/router/accounts.ts).
  await db.batch([
    db.insert(users).values({
      id,
      creationTime: args.now,
      teakUserId,
      identityOrigin: "workos",
      email,
      emailVerified: true,
      workosUserId: args.workosUserId,
      ...(args.name ? { name: args.name } : {}),
    }),
    db.insert(accounts).values({
      teakUserId,
      workosUserId: args.workosUserId,
      backend: "cloudflare",
      createdAt: args.now,
      updatedAt: args.now,
    }),
  ]);
  return { status: "linked", created: true, teakUserId };
};

/**
 * `bootstrap`: links or makes the signed-in owner and answers whether the
 * session may use it. `claims` are the verified session token's, or null
 * for a token that doesn't verify.
 */
export const bootstrapUser = async (
  db: GlobalDb,
  claims: JWTPayload | null,
  signup: SignupContext,
  options: {
    now: number;
    setUpNewAccount: (account: NewAccount) => Promise<void>;
    signupsPaused: boolean;
  }
): Promise<BootstrapResult> => {
  if (!(claims && typeof claims.sub === "string")) {
    return { status: "quarantined", reason: "invalid_session" };
  }
  if (claims.email_verified !== true) {
    return { status: "verify_email" };
  }
  const email = normalizeIdentityEmail(
    typeof claims.email === "string" ? claims.email : ""
  );
  if (!isStorableEmail(email)) {
    return { status: "quarantined", reason: "invalid_profile" };
  }
  const name = workosDisplayName(
    claims.name,
    claims.first_name,
    claims.last_name
  );
  const linked = await linkWorkosUser(db, {
    workosUserId: claims.sub,
    email,
    ...(name ? { name } : {}),
    now: options.now,
    signupsPaused: options.signupsPaused,
  });
  if (linked.status === "quarantined") {
    return linked.reason === "signups_frozen"
      ? { status: "frozen" }
      : { status: "quarantined", reason: linked.reason };
  }
  if (linked.created) {
    const method = signupMethodFromWorkos(signup.authMethod);
    await options.setUpNewAccount({
      teakUserId: linked.teakUserId,
      email,
      ...(method ? { method } : {}),
      ...(signup.platform ? { platform: signup.platform } : {}),
    });
  }
  const owner = await resolveSessionOwner(db, claims.sub, true);
  return owner.status === "ok"
    ? { status: "ok", teakUserId: owner.teakUserId }
    : { status: "quarantined", reason: owner.reason };
};

const BOOTSTRAP_ARGS = {
  "workosBootstrap:ensureUser": z.strictObject({}),
  "workosBootstrap:ensureUserWithSignup": signupArgs,
} as const;

export type BootstrapFunction = keyof typeof BOOTSTRAP_ARGS;

export const isBootstrapFunction = (name: string): name is BootstrapFunction =>
  Object.hasOwn(BOOTSTRAP_ARGS, name);

/** Asks again in a moment: the account's backend is changing. */
const retryShortly = (message: string): ReadResponse => {
  const answer = appAnswer(503, {
    code: "SERVICE_UNAVAILABLE",
    error: message,
  });
  answer.headers.push(["Retry-After", String(ACCOUNT_RETRY_AFTER_SECONDS)]);
  return answer;
};

/**
 * Whether sign-in runs here for this WorkOS user, where writes aren't on
 * for everyone: an account on teak-api, or a new one while new accounts are
 * born here (`NEW_ACCOUNT_BACKEND`). Null when it does, else the answer.
 * Before it makes an account it asks Convex, so someone Convex serves (whom
 * the backfill missed) never gets a second, empty one.
 */
export const bootstrapRefusal = async (
  env: Env,
  claims: JWTPayload | null
): Promise<ReadResponse | null> => {
  if (!(claims && typeof claims.sub === "string")) {
    return null;
  }
  const route = await routeAccount(env, { workosUserId: claims.sub });
  if (route.known) {
    return route.backend === "cloudflare"
      ? null
      : retryShortly("Your account is moving. Try again in a moment.");
  }
  if (route.backend !== "cloudflare") {
    return appAnswer(501, notServedBody("workosBootstrap:ensureUser"));
  }
  const source = copySourceConfig(env);
  const onConvex = source ? await findConvexAccount(source, claims.sub) : null;
  if (onConvex) {
    await registerAccount(env.GLOBAL_DB, {
      backend: "convex",
      teakUserId: onConvex.teakUserId,
      workosUserId: claims.sub,
    });
    console.warn("[router] registered an account the backfill missed", {
      teakUserId: onConvex.teakUserId,
    });
    return retryShortly("Your account is on its way. Try again in a moment.");
  }
  return null;
};

/**
 * Answers `ensureUser` or `ensureUserWithSignup` as the app API does. Where
 * teak-api stands beside a Convex deployment and takes writes (local
 * stacks), Convex links the owner and teak-api copies the account it hasn't
 * seen, as `/v1` credentials do (src/auth/v1Caller.ts): accounts start in
 * Convex until they move, and the E2E seeds write there.
 */
export const serveBootstrap = async (
  env: Env,
  name: BootstrapFunction,
  claims: JWTPayload | null,
  request: Request,
  body: string
): Promise<ReadResponse> => {
  const parsed = parseAppArgs(BOOTSTRAP_ARGS[name], body);
  if ("answer" in parsed) {
    return parsed.answer;
  }
  try {
    if (takesV1CredentialsViaConvex(env)) {
      const authorization = request.headers.get("Authorization");
      // The deployment's own Convex origin and a path from the fixed list.
      // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
      const response = await fetch(
        new URL(appApiPath(name), env.CONVEX_SITE_URL),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(authorization ? { Authorization: authorization } : {}),
          },
          body: body || "{}",
        }
      );
      const answer = (await response.json()) as unknown;
      const linked = answer as { status?: unknown; teakUserId?: unknown };
      if (
        response.ok &&
        linked.status === "ok" &&
        typeof linked.teakUserId === "string"
      ) {
        await copyFirstVisit(env, linked.teakUserId);
      }
      return appAnswer(response.status, answer);
    }
    if (!servesAllWrites(env)) {
      const refusal = await bootstrapRefusal(env, claims);
      if (refusal) {
        return refusal;
      }
    }
    const db = drizzle(env.GLOBAL_DB, { schema: globalSchema });
    const result = await bootstrapUser(db, claims, parsed.args, {
      now: Date.now(),
      signupsPaused: env.SIGNUPS_PAUSED?.trim().toLowerCase() === "true",
      setUpNewAccount: (account) =>
        vaultFor(env, account.teakUserId).setUpNewAccount(account),
    });
    return appAnswer(200, result);
  } catch (error) {
    return appFailure(error, "write");
  }
};
