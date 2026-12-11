import { Context, Effect, Layer, Schema } from "effect";
import { E2E_PASSWORD, uniqueEmail } from "../helpers/env";
import { Emulator } from "./emulator";
import { as, V1 } from "./v1";
import { eventually, NotYet, until } from "./waits";

// A throwaway Teak account on the local stack: a WorkOS emulator user,
// signed in, whose vault is open with its sample cards saved, and an API
// key for it. Every spec gets its own, so specs never share a library.

export interface Account {
  /** An API key for the account (`teakapi_...`). */
  readonly apiKey: string;
  readonly email: string;
  readonly password: string;
  /** An AuthKit session token, as the web app signs in with. */
  readonly session: string;
  readonly teakUserId: string;
}

export interface AccountOptions {
  /** Whether the emulator marks the address verified. Default true. */
  readonly emailVerified?: boolean;
  /** Skip making an API key (specs that make one in Settings). */
  readonly withoutKey?: boolean;
}

class Bootstrap extends Schema.Class<Bootstrap>("Bootstrap")({
  reason: Schema.optional(Schema.String),
  status: Schema.Literals(["ok", "verify_email", "frozen", "quarantined"]),
  teakUserId: Schema.optional(Schema.String),
}) {}

const VaultSetup = Schema.Struct({ status: Schema.String });
const CreatedKey = Schema.Struct({ id: Schema.String, key: Schema.String });

/**
 * Opens the account's vault the way the web app's first sign-in does
 * (`POST /v1/me/bootstrap`), retried until it answers `ok` (a cold Worker
 * can refuse the first calls), then waits for its sample cards. Answers a
 * session token and the Teak user id.
 */
export const openVault = Effect.fn("openVault")(function* (
  email: string,
  password: string = E2E_PASSWORD
): Effect.fn.Return<
  { session: string; teakUserId: string },
  never,
  Emulator | V1
> {
  const emulator = yield* Emulator;
  const v1 = yield* V1;
  const session = yield* emulator.sessionToken(email, password);
  const bootstrap = yield* eventually(
    `the Teak account for ${email}`,
    Effect.gen(function* () {
      const answer = yield* v1.send("POST", "/v1/me/bootstrap", {
        body: { platform: "web" },
      });
      if (answer.status !== 200) {
        return yield* new NotYet({
          message: `bootstrap answered ${answer.status}`,
        });
      }
      const opened = yield* Schema.decodeUnknownEffect(Bootstrap)(answer.body);
      if (opened.status !== "ok" || !opened.teakUserId) {
        return yield* new NotYet({
          message: `bootstrap answered ${opened.status}${opened.reason ? ` (${opened.reason})` : ""}`,
        });
      }
      return opened;
    }).pipe(as(session)),
    { timeout: "45 seconds" }
  );
  yield* until(
    `the sample cards for ${email}`,
    v1.send("GET", "/v1/vault-setup").pipe(
      Effect.flatMap((answer) =>
        Schema.decodeUnknownEffect(VaultSetup)(answer.body)
      ),
      Effect.map((setup) => setup.status),
      as(session)
    ),
    (status) => status === "ready",
    { timeout: "45 seconds" }
  );
  return { session, teakUserId: bootstrap.teakUserId ?? "" };
});

/** A new API key for the account, made as Settings makes one. */
export const createApiKey = Effect.fn("createApiKey")(function* (
  session: string,
  name = "E2E"
): Effect.fn.Return<typeof CreatedKey.Type, never, V1> {
  const v1 = yield* V1;
  const answer = yield* v1
    .send("POST", "/v1/api-keys", { body: { name } })
    .pipe(as(session));
  if (answer.status !== 201 && answer.status !== 200) {
    return yield* Effect.die(
      new Error(`POST /v1/api-keys answered ${answer.status}`)
    );
  }
  return yield* Schema.decodeUnknownEffect(CreatedKey)(answer.body).pipe(
    Effect.orDie
  );
});

/** A new account with an open vault and, unless asked not to, an API key. */
export const makeAccount = Effect.fn("makeAccount")(function* (
  label: string,
  options: AccountOptions = {}
): Effect.fn.Return<Account, never, Emulator | V1> {
  const emulator = yield* Emulator;
  const email = uniqueEmail(label);
  const password = E2E_PASSWORD;
  yield* emulator.createUser({
    email,
    emailVerified: options.emailVerified ?? true,
    password,
  });
  const { session, teakUserId } = yield* openVault(email, password);
  const apiKey = options.withoutKey ? "" : (yield* createApiKey(session)).key;
  return { apiKey, email, password, session, teakUserId } satisfies Account;
});

/** The account a spec file shares across its tests. */
export class TestAccount extends Context.Service<TestAccount, Account>()(
  "@teak/tests/effect/TestAccount"
) {
  static readonly layer = (label: string, options?: AccountOptions) =>
    Layer.effect(TestAccount, makeAccount(label, options));
}

/** Runs `effect` signed in with the spec's account's API key. */
export const asTestAccount = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R | TestAccount> =>
  Effect.gen(function* () {
    const { apiKey } = yield* TestAccount;
    return yield* as(apiKey)(effect);
  });
