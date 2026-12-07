import { waitForTeakAccount } from "@teak/scripts/lib/teak-account";
import { api } from "@teak/shared/appApi";
import { apiFetch } from "../helpers/api";
import { createEmulatorUser, sessionTokenFor } from "../helpers/emulator";
import { E2E_PASSWORD, env, uniqueEmail } from "../helpers/env";
import { connectMcp } from "../helpers/mcp";
import { expect, test } from "../helpers/test";

// The API edge (apps/core-worker/src/edge): it checks each credential once,
// charges the limits by it before reading a body, and hands the caller to
// the backend in the same invocation. Connect tokens for the API and MCP
// resources are in auth-runtime/consent.e2e.ts; MCP tools in 05-mcp.

const ME_BODY = { email: expect.any(String), id: expect.any(String) };

/** A signed-in account: its AuthKit session, a key, and its app API. */
const account = async (label: string) => {
  const email = uniqueEmail(label);
  await createEmulatorUser({
    email,
    emailVerified: true,
    password: E2E_PASSWORD,
  });
  const session = await sessionTokenFor(email, E2E_PASSWORD);
  const { client } = await waitForTeakAccount({
    accessToken: session,
    apiOrigin: env.apiUrl,
  });
  const created = await client.mutation(api.apiKeys.createUserApiKey, {});
  return { client, email, key: created.key, keyId: created.id, session };
};

const mcpPing = (key: string) =>
  fetch(env.mcpUrl, {
    method: "POST",
    headers: {
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });

test("each credential is checked once, as its owner, and refused once revoked", async () => {
  const { client, email, key, keyId, session } = await account("edge-auth");

  const byKey = await apiFetch("/v1/me", key);
  expect(byKey.status).toBe(200);
  const me = await byKey.json();
  expect(me).toMatchObject({ data: { ...ME_BODY, email } });

  // An AuthKit session reaches /v1 as the same user.
  const bySession = await apiFetch("/v1/me", session);
  expect(bySession.status).toBe(200);
  expect(await bySession.json()).toMatchObject({ data: { id: me.data.id } });

  // The same key opens MCP and lists the catalog.
  const mcp = await connectMcp(key);
  try {
    expect((await mcp.listTools()).tools.length).toBeGreaterThan(40);
  } finally {
    await mcp.close();
  }

  // A well-formed key nobody holds, and a token that isn't one.
  const unknown = await apiFetch(
    "/v1/me",
    `teakapi_secret_live_abcd9999_${"e".repeat(64)}`
  );
  expect(unknown.status).toBe(401);
  expect(await unknown.json()).toMatchObject({ code: "INVALID_API_KEY" });
  expect((await apiFetch("/v1/me", "not-a-credential")).status).toBe(401);

  // Revoked: refused on its very next request, on /v1 and MCP alike.
  await client.mutation(api.apiKeys.revokeUserApiKey, { keyId });
  expect((await apiFetch("/v1/me", key)).status).toBe(401);
  const mcpRefused = await mcpPing(key);
  expect(mcpRefused.status).toBe(401);
  expect(mcpRefused.headers.get("www-authenticate")).toContain(
    "resource_metadata"
  );
});

/**
 * Sends `send` in bursts of 20 until one answers 429, at most 8 bursts, so
 * all of them land inside the limit's minute even on a busy machine.
 */
const burstUntilLimited = async (send: () => Promise<Response>) => {
  const statuses: number[] = [];
  let limited: Response | undefined;
  for (let burst = 0; burst < 8 && !limited; burst++) {
    const responses = await Promise.all(Array.from({ length: 20 }, send));
    for (const response of responses) {
      statuses.push(response.status);
      if (response.status === 429 && !limited) {
        limited = response;
      } else {
        await response.body?.cancel();
      }
    }
  }
  expect(statuses.filter((status) => status === 200).length).toBeGreaterThan(
    100
  );
  expect(statuses.every((status) => status === 200 || status === 429)).toBe(
    true
  );
  expect(limited?.status).toBe(429);
  // The edge's coarse limit says a minute; the caller's exact limit, in
  // their vault, says when its next token is due.
  const retryAfter = Number(limited?.headers.get("retry-after"));
  expect(Number.isInteger(retryAfter)).toBe(true);
  expect(retryAfter).toBeGreaterThanOrEqual(1);
  expect(retryAfter).toBeLessThanOrEqual(60);
  return limited as Response;
};

test("past 120 requests a minute, the API answers 429 with when to retry", async () => {
  const { key } = await account("edge-limit");
  const limited = await burstUntilLimited(() => apiFetch("/v1/me", key));
  expect(await limited.json()).toMatchObject({ code: "RATE_LIMITED" });
});

test("past 120 requests a minute, MCP answers a JSON-RPC 429 with when to retry", async () => {
  const { key } = await account("edge-limit-mcp");
  const limited = await burstUntilLimited(() => mcpPing(key));
  expect(await limited.json()).toMatchObject({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -31_429, message: "Too many requests" },
  });
});
