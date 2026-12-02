#!/usr/bin/env bun
/**
 * Mints or revokes an API key for the running dev stack's seeded account, so
 * the API, CLI and MCP recipes run without a browser. It signs in to WorkOS
 * staging with the account in .agents/.state/stack.json and calls the same
 * mutations Settings → Security → API keys does. The key goes to the ignored
 * .agents/.state/verify/api-key.json (owner-only); stdout shows only its
 * masked prefix. Creating keys through Settings is itself a feature to
 * verify: use the browser recipe for that, and this helper for everything
 * that just needs a key.
 *
 * Usage:
 *   bun .agents/skills/verify-teak/scripts/api-key.ts mint
 *   bun .agents/skills/verify-teak/scripts/api-key.ts check    # 200 or 401
 *   bun .agents/skills/verify-teak/scripts/api-key.ts revoke   # also clears a key revoked in Settings
 *   bun .agents/skills/verify-teak/scripts/api-key.ts session  # an AuthKit access token, for the app API (dev or local stack)
 * Then: export TEAK_API_KEY="$(jq -r .key .agents/.state/verify/api-key.json)"
 * The session token (15 minutes) goes to .agents/.state/verify/session.json.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { WorkOS } from "@workos-inc/node";
import { api } from "../../../../packages/convex/_generated/api.js";
import {
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
} from "../../../../scripts/dev/local-stack/config.ts";
import { loadTargetEnv } from "../../../../scripts/env/env-loader.ts";
import { currentStack } from "../../../../scripts/lib/stack-state.ts";
import { waitForTeakAccount } from "../../../../scripts/lib/teak-account.ts";
import { describeWorkosError } from "../../../../scripts/lib/workos-test-session.ts";
import { readDevWorkosApiKey } from "../../../../scripts/setup/setup-workos.ts";

const ROOT = join(import.meta.dir, "../../../..");
const KEY_PATH = join(ROOT, ".agents/.state/verify/api-key.json");
const SESSION_PATH = join(ROOT, ".agents/.state/verify/session.json");

const fail = (message: string): never => {
  console.error(`api-key: ${message}`);
  process.exit(1);
};

const signIn = async () => {
  const { phase, state } = currentStack(ROOT);
  if (!(state && phase === "ready")) {
    return fail(
      "the dev stack isn't running; start it with `bun run dev --detach`"
    );
  }
  if (state.mode !== "dev" || !state.account) {
    return fail(
      "only the dev stack's seeded account is supported; on the E2E stack, create keys in Settings"
    );
  }
  const env = loadTargetEnv("web").values;
  // The web app runs without the key; the dev deployment holds it.
  const apiKey = await readDevWorkosApiKey();
  const clientId = env.get("WORKOS_CLIENT_ID") ?? "";
  let accessToken: string;
  try {
    ({ accessToken } = await new WorkOS(apiKey, {
      clientId,
    }).userManagement.authenticateWithPassword({
      clientId,
      email: state.account.email,
      password: state.account.password,
    }));
  } catch (error) {
    return fail(`WorkOS sign-in failed (${describeWorkosError(error)})`);
  }
  const { client } = await waitForTeakAccount({
    accessToken,
    convexUrl: state.urls.convexUrl,
  });
  return { accessToken, client, apiUrl: state.urls.apiOrigin };
};

/**
 * A session on the local stack (`bun run dev --local`), signed in to its
 * WorkOS emulator as the stack's own account.
 */
const signInToEmulator = async () => {
  const { state } = currentStack(ROOT);
  const origin = state?.urls.emulatorOrigin;
  if (!(state?.account && origin)) {
    return fail("the local stack has no WorkOS emulator or account");
  }
  // The origin is this checkout's local emulator, from its stack state.
  const response = await fetch(
    new URL("/user_management/authenticate", origin),
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${EMULATOR_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_id: EMULATOR_CLIENT_ID,
        client_secret: EMULATOR_API_KEY,
        email: state.account.email,
        grant_type: "password",
        password: state.account.password,
      }),
    }
  );
  if (!response.ok) {
    return fail(`WorkOS emulator sign-in failed (${response.status})`);
  }
  const { access_token: accessToken } = (await response.json()) as {
    access_token?: unknown;
  };
  return { accessToken: String(accessToken), apiUrl: state.urls.apiOrigin };
};

/** The app API signs in with the session itself, as the apps do. */
const session = async () => {
  const { phase, state } = currentStack(ROOT);
  const { accessToken, apiUrl } =
    phase === "ready" && state?.mode === "e2e"
      ? await signInToEmulator()
      : await signIn();
  mkdirSync(dirname(SESSION_PATH), { recursive: true });
  writeFileSync(
    SESSION_PATH,
    `${JSON.stringify({ accessToken, apiUrl }, null, 2)}\n`,
    { mode: 0o600 }
  );
  console.log(`api-key: saved a 15-minute session token to ${SESSION_PATH}`);
};

const mint = async () => {
  if (existsSync(KEY_PATH)) {
    return fail(`${KEY_PATH} already holds a key; revoke it first`);
  }
  const { client, apiUrl } = await signIn();
  const created = await client.mutation(api.apiKeys.createUserApiKey, {
    name: "verify-teak",
  });
  mkdirSync(dirname(KEY_PATH), { recursive: true });
  writeFileSync(
    KEY_PATH,
    `${JSON.stringify({ id: created.id, key: created.key, apiUrl }, null, 2)}\n`,
    { mode: 0o600 }
  );
  console.log(`api-key: minted ${created.keyPrefix}_•••• for ${apiUrl}`);
  console.log(`api-key: saved to ${KEY_PATH}`);
};

interface SavedKey {
  apiUrl: string;
  id: string;
  key: string;
}

const readSaved = (): SavedKey => {
  if (!existsSync(KEY_PATH)) {
    return fail(`no key at ${KEY_PATH}`);
  }
  return JSON.parse(readFileSync(KEY_PATH, "utf-8")) as SavedKey;
};

/**
 * Whether a GET /v1/me answer means the key itself is revoked. Only the
 * API's INVALID_API_KEY code says so; any other 401 leaves the key live.
 */
export const isRevokedKeyAnswer = (status: number, body: unknown): boolean =>
  status === 401 &&
  typeof body === "object" &&
  body !== null &&
  (body as { code?: unknown }).code === "INVALID_API_KEY";

// GET /v1/me with the saved key: 200 while it works, 401 INVALID_API_KEY once
// it is revoked. The key never leaves this process.
const askMe = async (
  saved: SavedKey
): Promise<{ revoked: boolean; status: number }> => {
  const response = await fetch(`${saved.apiUrl}/v1/me`, {
    headers: { Authorization: `Bearer ${saved.key}` },
    signal: AbortSignal.timeout(30_000),
  });
  const body: unknown = await response.json().catch(() => null);
  return {
    revoked: isRevokedKeyAnswer(response.status, body),
    status: response.status,
  };
};

const check = async () => {
  const { revoked, status } = await askMe(readSaved());
  console.log(
    `api-key: GET /v1/me answered ${status}${revoked ? " (key revoked)" : ""}`
  );
};

const revoke = async () => {
  const saved = readSaved();
  if ((await askMe(saved)).revoked) {
    rmSync(KEY_PATH);
    console.log("api-key: already revoked; removed the saved key");
    return;
  }
  const { client } = await signIn();
  await client.mutation(api.apiKeys.revokeUserApiKey, { keyId: saved.id });
  rmSync(KEY_PATH);
  console.log("api-key: revoked and removed the saved key");
};

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "mint") {
    await mint();
  } else if (command === "check") {
    await check();
  } else if (command === "revoke") {
    await revoke();
  } else if (command === "session") {
    await session();
  } else {
    fail("usage: api-key.ts mint | check | revoke | session");
  }
}
