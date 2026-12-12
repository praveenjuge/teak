#!/usr/bin/env bun
/**
 * Mints or revokes an API key for the running dev stack's seeded account, so
 * the API, CLI and MCP recipes run without a browser. It signs in to the
 * stack's WorkOS emulator with the account in .agents/.state/stack.json and
 * calls the `/v1/api-keys` operations Settings → Security → API keys uses. The key goes to the ignored
 * .agents/.state/verify/api-key.json (owner-only); stdout shows only its
 * masked prefix. Creating keys through Settings is itself a feature to
 * verify: use the browser recipe for that, and this helper for everything
 * that just needs a key.
 *
 * Usage:
 *   bun .agents/skills/verify-teak/scripts/api-key.ts mint
 *   bun .agents/skills/verify-teak/scripts/api-key.ts check    # 200 or 401
 *   bun .agents/skills/verify-teak/scripts/api-key.ts revoke   # also clears a key revoked in Settings
 *   bun .agents/skills/verify-teak/scripts/api-key.ts session  # an AuthKit access token, for session-only /v1 calls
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
import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import {
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
} from "../../../../scripts/dev/local-stack/config.ts";
import { loopbackUrl } from "../../../../scripts/lib/e2e-session.ts";
import { currentStack } from "../../../../scripts/lib/stack-state.ts";
import {
  openTeakAccount,
  v1Request,
} from "../../../../scripts/lib/teak-account.ts";

const ROOT = join(import.meta.dir, "../../../..");
const KEY_PATH = join(ROOT, ".agents/.state/verify/api-key.json");
const SESSION_PATH = join(ROOT, ".agents/.state/verify/session.json");

const fail = (message: string): never => {
  console.error(`api-key: ${message}`);
  process.exit(1);
};

const Token = Schema.Struct({ access_token: Schema.String });
const Key = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  keyPrefix: Schema.String,
});

/** Sign in against this checkout's emulator and open the seeded account. */
const signIn = Effect.gen(function* () {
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
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.post(
      loopbackUrl("/user_management/authenticate", state.urls.emulatorOrigin)
    ).pipe(
      HttpClientRequest.bearerToken(EMULATOR_API_KEY),
      HttpClientRequest.bodyJsonUnsafe({
        client_id: EMULATOR_CLIENT_ID,
        client_secret: EMULATOR_API_KEY,
        email: state.account.email,
        grant_type: "password",
        password: state.account.password,
      })
    )
  );
  if (response.status !== 200) {
    return fail(`WorkOS emulator sign-in failed (${response.status})`);
  }
  const { access_token: accessToken } = yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Token)),
    Effect.mapError(() => "Invalid sign-in response")
  );
  const apiUrl = state.urls.apiOrigin;
  yield* openTeakAccount({ accessToken, apiOrigin: apiUrl });
  return { accessToken, apiUrl };
});

/** Session-only `/v1` operations sign in with the session itself, as the apps do. */
const session = Effect.gen(function* () {
  const { accessToken, apiUrl } = yield* signIn;
  mkdirSync(dirname(SESSION_PATH), { recursive: true });
  writeFileSync(
    SESSION_PATH,
    `${JSON.stringify({ accessToken, apiUrl }, null, 2)}\n`,
    { mode: 0o600 }
  );
  console.log(`api-key: saved a 15-minute session token to ${SESSION_PATH}`);
});

const mint = Effect.gen(function* () {
  if (existsSync(KEY_PATH)) {
    return fail(`${KEY_PATH} already holds a key; revoke it first`);
  }
  const { accessToken, apiUrl } = yield* signIn;
  const created = yield* v1Request(
    apiUrl,
    accessToken,
    "POST",
    "/v1/api-keys",
    { name: "verify-teak" }
  ).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Key)),
    Effect.catchTag("SchemaError", () => Effect.fail("Invalid key response"))
  );
  mkdirSync(dirname(KEY_PATH), { recursive: true });
  writeFileSync(
    KEY_PATH,
    `${JSON.stringify({ id: created.id, key: created.key, apiUrl }, null, 2)}\n`,
    { mode: 0o600 }
  );
  console.log(`api-key: minted ${created.keyPrefix}_•••• for ${apiUrl}`);
  console.log(`api-key: saved to ${KEY_PATH}`);
});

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
const askMe = Effect.fnUntraced(function* (saved: SavedKey) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.get(
      loopbackUrl(`${saved.apiUrl}/v1/me`, saved.apiUrl)
    ).pipe(HttpClientRequest.bearerToken(saved.key))
  );
  const body = yield* response.json.pipe(Effect.orElseSucceed(() => null));
  return {
    revoked: isRevokedKeyAnswer(response.status, body),
    status: response.status,
  };
});

const check = Effect.gen(function* () {
  const { revoked, status } = yield* askMe(readSaved()).pipe(
    Effect.timeout("30 seconds")
  );
  console.log(
    `api-key: GET /v1/me answered ${status}${revoked ? " (key revoked)" : ""}`
  );
});

const revoke = Effect.gen(function* () {
  const saved = readSaved();
  if ((yield* askMe(saved).pipe(Effect.timeout("30 seconds"))).revoked) {
    rmSync(KEY_PATH);
    console.log("api-key: already revoked; removed the saved key");
    return;
  }
  const { apiUrl, accessToken } = yield* signIn;
  if (saved.apiUrl !== apiUrl) {
    return fail("saved key belongs to a different stack");
  }
  yield* v1Request(
    apiUrl,
    accessToken,
    "DELETE",
    `/v1/api-keys/${encodeURIComponent(saved.id)}`
  );
  rmSync(KEY_PATH);
  console.log("api-key: revoked and removed the saved key");
});

if (import.meta.main) {
  const commands = { mint, check, revoke, session };
  const command = process.argv[2];
  if (!(command && Object.hasOwn(commands, command))) {
    fail("usage: api-key.ts mint | check | revoke | session");
  }
  await Effect.runPromise(
    commands[command as keyof typeof commands].pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provide(FetchHttpClient.layer),
      Effect.catch((error) =>
        Effect.sync(() =>
          fail(typeof error === "string" ? error : error.message)
        )
      )
    )
  );
}
