import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { api } from "@teak/shared/appApi";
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

export interface LocalDevIdentity {
  email: string;
  password: string;
  /** The emulator's pinned RSA signing key, PEM. */
  signingKey: string;
  /** The emulator's pinned WorkOS user ID. */
  userId: string;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A WorkOS-shaped user ID: `user_` and a 26-character ULID. */
const workosUserId = () =>
  `user_01${Array.from(randomBytes(24), (byte) => CROCKFORD[byte % 32]).join("")}`;

export const localDevEmail = (namespace: string) =>
  `dev+local-${namespace.replace(/[^a-z0-9-]/gi, "-").toLowerCase()}@example.org`;

const isIdentity = (value: unknown): value is LocalDevIdentity => {
  const identity = value as Partial<LocalDevIdentity> | null;
  return (
    typeof identity?.email === "string" &&
    typeof identity.password === "string" &&
    typeof identity.signingKey === "string" &&
    typeof identity.userId === "string"
  );
};

/** This checkout's dev identity, made on first use. */
export const localDevIdentity = (
  namespace: string,
  path = IDENTITY_PATH
): LocalDevIdentity => {
  if (existsSync(path)) {
    const saved: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (isIdentity(saved)) {
      return saved;
    }
  }
  const identity: LocalDevIdentity = {
    email: localDevEmail(namespace),
    password: `Teak-${randomBytes(12).toString("base64url")}1!`,
    signingKey: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString(),
    userId: workosUserId(),
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(identity, null, 2)}\n`, {
    mode: 0o600,
  });
  return identity;
};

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

/**
 * Opens the dev user's vault, seeds the sample cards into a new one, and
 * returns the sign-in `bun run dev --status` prints.
 */
export const seedLocalDevAccount = async (
  urls: StackUrls,
  identity: LocalDevIdentity
): Promise<Pick<StackState, "account" | "notes">> => {
  // The origin is this checkout's local emulator.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = await fetch(
    new URL("/user_management/authenticate", urls.emulatorOrigin),
    {
      body: JSON.stringify({
        client_id: EMULATOR_CLIENT_ID,
        client_secret: EMULATOR_API_KEY,
        email: identity.email,
        grant_type: "password",
        password: identity.password,
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    }
  );
  if (!response.ok) {
    throw new Error(
      `The WorkOS emulator refused the dev sign-in: ${response.status}`
    );
  }
  const session = (await response.json()) as { access_token: string };
  const { client } = await waitForTeakAccount({
    accessToken: session.access_token,
    apiOrigin: urls.apiOrigin,
  });
  const seeded = await seedDevPack(urls.apiOrigin, {
    pack: "sample",
    workosUserId: identity.userId,
  }).then(
    (result) =>
      result.status === "seeded"
        ? `its vault is seeded with ${result.cards} sample cards`
        : "its vault is kept from the last run",
    (error: unknown) =>
      `seeding skipped (${error instanceof Error ? error.message : String(error)})`
  );
  // Compile the reads the app makes first, so the first page load is quick.
  await client
    .query(api.cards.searchCardsPaginated, {
      paginationOpts: { cursor: null, numItems: 30 },
    })
    .catch(() => undefined);
  return {
    account: { email: identity.email, password: identity.password },
    notes: [
      `Sign in as ${identity.email} / ${identity.password} (WorkOS emulator); ${seeded}.`,
    ],
  };
};
