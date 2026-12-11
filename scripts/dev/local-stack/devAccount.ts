import { generateKeyPairSync, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { Data, Effect, FileSystem, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { seedDevPack } from "../../lib/local-backend.ts";
import type { StackState, StackUrls } from "../../lib/stack-state.ts";
import { waitForTeakAccount } from "../../lib/teak-account.ts";
import { EMULATOR_API_KEY, EMULATOR_CLIENT_ID } from "./config.ts";

// The account `bun run dev` signs in with. Its WorkOS identity (user ID,
// email, password) and the emulator's signing key are made once per checkout
// and kept in .agents/.state, so the emulator, which keeps everything in
// memory, comes back with the same user and keys on every start: the local
// vault stays this user's, and a session the browser holds still verifies.
// Once the stack answers, a first sign-in opens the vault (`ensureUserWithSignup`) and
// The backend's dev seed adds the sample cards to a vault that has only its
// onboarding ones.

const IDENTITY_PATH = join(
  import.meta.dir,
  "../../../.agents/.state/local-dev-account.json"
);

const LocalDevIdentity = Schema.Struct({
  email: Schema.String,
  password: Schema.String,
  /** The emulator's pinned RSA signing key, PEM. */
  signingKey: Schema.String,
  /** The emulator's pinned WorkOS user ID. */
  userId: Schema.String,
});
export type LocalDevIdentity = typeof LocalDevIdentity.Type;

const decodeIdentity = Schema.decodeUnknownOption(
  Schema.fromJsonString(LocalDevIdentity)
);

export class DevSignInRefused extends Data.TaggedError("DevSignInRefused")<{
  readonly message: string;
}> {}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A WorkOS-shaped user ID: `user_` and a 26-character ULID. */
const workosUserId = () =>
  `user_01${Array.from(randomBytes(24), (byte) => CROCKFORD[byte % 32]).join("")}`;

export const localDevEmail = (namespace: string) =>
  `dev+local-${namespace.replace(/[^a-z0-9-]/gi, "-").toLowerCase()}@example.org`;

/** This checkout's dev identity, made on first use. */
export const localDevIdentity = Effect.fn("localDevIdentity")(function* (
  namespace: string,
  path: string = IDENTITY_PATH
) {
  const fs = yield* FileSystem.FileSystem;
  const saved = (yield* fs.readFileString(path).pipe(Effect.option)).pipe(
    Option.flatMap(decodeIdentity)
  );
  if (Option.isSome(saved)) {
    return saved.value;
  }
  const identity: LocalDevIdentity = {
    email: localDevEmail(namespace),
    password: `Teak-${randomBytes(12).toString("base64url")}1!`,
    signingKey: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString(),
    userId: workosUserId(),
  };
  yield* fs.makeDirectory(dirname(path), { recursive: true });
  yield* fs.writeFileString(path, `${JSON.stringify(identity, null, 2)}\n`, {
    mode: 0o600,
  });
  return identity;
});

/** The emulator's seed user and signing key for this identity. */
export const emulatorDevIdentity = (identity: LocalDevIdentity) => ({
  signingKey: { privateKey: identity.signingKey },
  user: {
    email: identity.email,
    email_verified: true,
    first_name: "Teak",
    id: identity.userId,
    last_name: "Dev",
    password: identity.password,
  },
});

const EmulatorSession = Schema.Struct({ access_token: Schema.String });

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Opens the dev user's vault, seeds the sample cards into a new one, and
 * returns the sign-in `bun run dev --status` prints.
 */
export const seedLocalDevAccount = Effect.fn("seedLocalDevAccount")(function* (
  urls: StackUrls,
  identity: LocalDevIdentity
) {
  const client = yield* HttpClient.HttpClient;
  // The origin is this checkout's local emulator.
  const session = yield* HttpClientRequest.post(
    new URL("/user_management/authenticate", urls.emulatorOrigin)
  ).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      client_id: EMULATOR_CLIENT_ID,
      client_secret: EMULATOR_API_KEY,
      email: identity.email,
      grant_type: "password",
      password: identity.password,
    }),
    client.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(EmulatorSession)),
    Effect.mapError(
      (error) =>
        new DevSignInRefused({
          message: `The WorkOS emulator refused the dev sign-in: ${errorText(error)}`,
        })
    )
  );
  const { call } = yield* Effect.tryPromise({
    try: () =>
      waitForTeakAccount({
        accessToken: session.access_token,
        apiOrigin: urls.apiOrigin,
      }),
    catch: (error) => new DevSignInRefused({ message: errorText(error) }),
  });
  const seeded = yield* Effect.tryPromise({
    try: () =>
      seedDevPack(urls.apiOrigin, {
        pack: "sample",
        workosUserId: identity.userId,
      }),
    catch: errorText,
  }).pipe(
    Effect.match({
      onFailure: (reason) => `seeding skipped (${reason})`,
      onSuccess: (result) =>
        result.status === "seeded"
          ? `its vault is seeded with ${result.cards} sample cards`
          : "its vault is kept from the last run",
    })
  );
  // Compile the reads the app makes first, so the first page load is quick.
  yield* Effect.promise(() =>
    call("GET", "/v1/cards?limit=30").catch(() => undefined)
  );
  return {
    account: { email: identity.email, password: identity.password },
    notes: [
      `Sign in as ${identity.email} / ${identity.password} (WorkOS emulator); ${seeded}.`,
    ],
  } satisfies Pick<StackState, "account" | "notes">;
});
