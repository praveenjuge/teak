import type { Doc } from "@teak/api/appApi/model";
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
import { Data, Effect, Schema } from "effect";
import { type GlobalDatabaseFailed, globalDb, Vaults } from "../../services";
import { readSetting, settings } from "../../services/config";
import { asGlobalFailure } from "../../services/globalDatabase";
import type { Env } from "../env";
import { users } from "../global/schema";
import {
  appAnswer,
  appFailureAnswer,
  appOutcome,
  parseAppArgs,
  type ReadResponse,
} from "../reads/appApi";
import type { GlobalDb } from "../reads/context";
import { documentsOfRows } from "../reads/documents";
import { resolveSessionOwner } from "../reads/session";
import { newDocumentId } from "../writes/store";
import type { JwtClaims } from "./jwksCache";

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
export const signupArgs = Schema.Struct({
  authMethod: Schema.optional(Schema.String),
  platform: Schema.Literals(SIGNUP_PLATFORMS).pipe(Schema.optional),
});
export type SignupContext = typeof signupArgs.Type;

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

/** Sign-in's WorkOS user or profile can't be linked to an owner. */
export class WorkosLinkRefused extends Data.TaggedError("WorkosLinkRefused")<{
  readonly message: string;
}> {}

/** `emailHeldByLiveOwner`: a deleted account doesn't keep its address. */
const emailHeldByLiveOwner = Effect.fnUntraced(function* (
  db: GlobalDb,
  email: string
) {
  const { sql } = db;
  const holders = yield* asGlobalFailure(
    sql<{
      deletedAt: number | null;
      workosDeletedAt: number | null;
    }>`SELECT deleted_at AS "deletedAt", workos_deleted_at AS "workosDeletedAt" FROM users WHERE email = ${email} ORDER BY creation_time DESC LIMIT ${EMAIL_HOLDER_ROWS}`
  );
  return holders.some(
    (holder) => holder.deletedAt === null && holder.workosDeletedAt === null
  );
});

type UserRow = Doc<"users">;

/** The users row of a WorkOS user, or none. */
const userOf = (db: GlobalDb, workosUserId: string) =>
  asGlobalFailure(
    db.sql`SELECT * FROM users WHERE workos_user_id = ${workosUserId} LIMIT 1`
  ).pipe(Effect.map((rows) => documentsOfRows<UserRow>(users, rows)[0]));

/** `syncOwnerFromClaims`: the signed claims are the newest profile. */
const syncOwner = Effect.fnUntraced(function* (
  db: GlobalDb,
  owner: UserRow,
  email: string,
  name: string | undefined
) {
  if (
    owner.deletedAt !== undefined ||
    owner.workosDeletedAt !== undefined ||
    owner.deletionStartedAt !== undefined
  ) {
    return;
  }
  const patch: {
    email?: string;
    email_verified?: number;
    name?: string | null;
  } = {};
  if (!owner.emailVerified) {
    patch.email_verified = 1;
  }
  if (owner.name !== name) {
    patch.name = name ?? null;
  }
  if (
    owner.email !== email &&
    isStorableEmail(email) &&
    !(yield* emailHeldByLiveOwner(db, email))
  ) {
    patch.email = email;
  }
  if (Object.keys(patch).length) {
    yield* asGlobalFailure(
      db.sql`UPDATE users SET ${db.sql.update(patch)} WHERE id = ${owner._id}`
    );
  }
});

type Linked =
  | { status: "linked"; created: boolean; teakUserId: string }
  | { status: "quarantined"; reason: "workos_deleted_user" | "signups_frozen" };

/**
 * `linkWorkosUser`: the owner for this WorkOS user, made when there is none.
 * A new account is answered with `created`, for its vault to be set up.
 */
const linkWorkosUser = Effect.fn("bootstrap.linkWorkosUser")(function* (
  db: GlobalDb,
  args: {
    email: string;
    name?: string;
    now: number;
    signupsPaused: boolean;
    workosUserId: string;
  }
): Effect.fn.Return<Linked, GlobalDatabaseFailed | WorkosLinkRefused> {
  const email = normalizeIdentityEmail(args.email);
  if (
    !(validId(args.workosUserId) && email) ||
    email.length > 320 ||
    hasControls(email)
  ) {
    return yield* new WorkosLinkRefused({
      message: "Invalid WorkOS linking input",
    });
  }
  const linked = yield* userOf(db, args.workosUserId);
  if (linked && linked.workosDeletedAt !== undefined) {
    return { status: "quarantined", reason: "workos_deleted_user" };
  }
  if (linked) {
    yield* syncOwner(db, linked, email, args.name);
    return { status: "linked", created: false, teakUserId: linked.teakUserId };
  }
  if (args.signupsPaused) {
    return { status: "quarantined", reason: "signups_frozen" };
  }
  if (!(WORKOS_USER_ID.test(args.workosUserId) && isStorableEmail(email))) {
    return yield* new WorkosLinkRefused({
      message: "Invalid WorkOS creation input",
    });
  }
  const id = newDocumentId();
  const teakUserId = `teak_${id}`;
  const [collision] = yield* asGlobalFailure(
    db.sql`SELECT id FROM users WHERE teak_user_id = ${teakUserId} LIMIT 1`
  );
  if (collision) {
    return yield* new WorkosLinkRefused({
      message: "Permanent Teak owner collision",
    });
  }
  yield* asGlobalFailure(
    db.sql`INSERT INTO users ${db.sql.insert({
      id,
      creation_time: args.now,
      teak_user_id: teakUserId,
      identity_origin: "workos",
      email,
      email_verified: 1,
      workos_user_id: args.workosUserId,
      name: args.name || null,
    })}`
  );
  return { status: "linked", created: true, teakUserId };
});

/**
 * `bootstrap`: links or makes the signed-in owner and answers whether the
 * session may use it. `claims` are the verified session token's, or null
 * for a token that doesn't verify.
 */
export const bootstrapUser = Effect.fn("bootstrap.user")(function* <E>(
  db: GlobalDb,
  claims: JwtClaims | null,
  signup: SignupContext,
  options: {
    now: number;
    setUpNewAccount: (account: NewAccount) => Effect.Effect<void, E>;
    signupsPaused: boolean;
  }
): Effect.fn.Return<
  BootstrapResult,
  E | GlobalDatabaseFailed | WorkosLinkRefused
> {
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
  const workosUserId = claims.sub;
  const linked = yield* linkWorkosUser(db, {
    workosUserId,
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
    yield* options.setUpNewAccount({
      teakUserId: linked.teakUserId,
      email,
      ...(method ? { method } : {}),
      ...(signup.platform ? { platform: signup.platform } : {}),
    });
  }
  const owner = yield* resolveSessionOwner(db, workosUserId, true);
  return owner.status === "ok"
    ? { status: "ok", teakUserId: owner.teakUserId }
    : { status: "quarantined", reason: owner.reason };
});

const BOOTSTRAP_ARGS = {
  "workosBootstrap:ensureUserWithSignup": signupArgs,
} as const;

export type BootstrapFunction = keyof typeof BOOTSTRAP_ARGS;

export const isBootstrapFunction = (name: string): name is BootstrapFunction =>
  Object.hasOwn(BOOTSTRAP_ARGS, name);

/** Links or makes the session's Teak account (`bootstrapUser`). */
export const bootstrap = (
  env: Env,
  claims: JwtClaims | null,
  args: SignupContext
) =>
  bootstrapUser(globalDb(env), claims, args, {
    now: Date.now(),
    signupsPaused: readSetting(env, settings.signupsPaused),
    setUpNewAccount: (account) =>
      Vaults.use((vaults) =>
        vaults.call(account.teakUserId, (vault) =>
          vault.setUpNewAccount(account)
        )
      ).pipe(Effect.provide(Vaults.layer(env.USER_VAULT))),
  });

/** Answers `ensureUserWithSignup` as the app API does. */
export const bootstrapAnswer = (
  env: Env,
  name: BootstrapFunction,
  claims: JwtClaims | null,
  body: string
): Effect.Effect<ReadResponse> => {
  const parsed = parseAppArgs(BOOTSTRAP_ARGS[name], body);
  if ("answer" in parsed) {
    return Effect.succeed(parsed.answer);
  }
  return appOutcome(() => bootstrap(env, claims, parsed.args)).pipe(
    Effect.map((result) => appAnswer(200, result)),
    Effect.catch((error) => appFailureAnswer(error, "write"))
  );
};
