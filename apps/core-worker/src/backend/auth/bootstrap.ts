import {
  SIGNUP_PLATFORMS,
  signupMethodFromWorkos,
} from "@teak/shared/analytics";
import {
  isStorableEmail,
  normalizeIdentityEmail,
  WORKOS_USER_ID,
  workosDisplayName,
} from "@teak/shared/workosIds";
import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { JWTPayload } from "jose";
import { z } from "zod";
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
import { resolveSessionOwner } from "../reads/session";
import { vaultFor } from "../vault/userVault";
import { newDocumentId } from "../writes/store";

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
  // the backend's from its first request.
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
  "workosBootstrap:ensureUserWithSignup": signupArgs,
} as const;

export type BootstrapFunction = keyof typeof BOOTSTRAP_ARGS;

export const isBootstrapFunction = (name: string): name is BootstrapFunction =>
  Object.hasOwn(BOOTSTRAP_ARGS, name);

/** Links or makes the session's Teak account (`bootstrapUser`). */
export const runBootstrap = async (
  env: Env,
  claims: JWTPayload | null,
  args: SignupContext
): Promise<BootstrapResult> =>
  await bootstrapUser(
    drizzle(env.GLOBAL_DB, { schema: globalSchema }),
    claims,
    args,
    {
      now: Date.now(),
      signupsPaused: env.SIGNUPS_PAUSED?.trim().toLowerCase() === "true",
      setUpNewAccount: (account) =>
        vaultFor(env, account.teakUserId).setUpNewAccount(account),
    }
  );

/** Answers `ensureUserWithSignup` as the app API does. */
export const serveBootstrap = async (
  env: Env,
  name: BootstrapFunction,
  claims: JWTPayload | null,
  body: string
): Promise<ReadResponse> => {
  const parsed = parseAppArgs(BOOTSTRAP_ARGS[name], body);
  if ("answer" in parsed) {
    return parsed.answer;
  }
  try {
    return appAnswer(200, await runBootstrap(env, claims, parsed.args));
  } catch (error) {
    return appFailure(error, "write");
  }
};
