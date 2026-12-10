import { apiFetch } from "../helpers/api";
import { createApiAccount } from "../helpers/app";
import { sessionTokenFor } from "../helpers/emulator";
import { E2E_PASSWORD, env } from "../helpers/env";
import { expect, test } from "../helpers/test";

let apiKey = "";
let sessionToken = "";
test.beforeAll(async () => {
  const account = await createApiAccount("teak-api");
  apiKey = account.apiKey;
  sessionToken = await sessionTokenFor(account.email, E2E_PASSWORD);
});

const get = (path: string, init: RequestInit = {}) =>
  // This checkout's local API (the Core Worker's `/api`); tests pass literal
  // paths.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  fetch(`${env.apiUrl}${path}`, init);

// A JWT-shaped bearer AuthKit didn't sign is checked as a Connect token,
// which the local stack doesn't configure, so the forgery here is a real
// session token with its signature changed.
const forgedSession = () => `${sessionToken.slice(0, -5)}AAAAA`;

test("healthz reports teak-api and each dependency healthy", async () => {
  const health = await get("/v1/healthz");
  expect(health.status).toBe(200);
  expect(health.headers.get("cache-control")).toBe("private, no-store");
  const body = await health.json();
  expect(body).toMatchObject({
    service: "teak-api",
    ok: true,
    checks: {
      global: { ok: true, migrations: expect.any(Number) },
      vault: { ok: true, migrations: expect.any(Number) },
      core: { ok: true },
    },
  });
  expect(body.checks.global.migrations).toBeGreaterThan(0);
  expect(body.checks.vault.migrations).toBeGreaterThan(0);

  const publicHealth = await get("/healthz");
  expect(publicHealth.status).toBe(200);
  expect(publicHealth.headers.get("access-control-allow-origin")).toBe("*");
  expect(await publicHealth.json()).toEqual({
    status: "ok",
    service: "teak-api",
    version: "v1",
  });

  const unknown = await get("/v1/nope");
  expect(unknown.status).toBe(404);
  expect(await unknown.json()).toEqual({
    code: "NOT_FOUND",
    error: "No such route",
  });
});

test("/v1 answers only a genuine session token", async () => {
  const session = await apiFetch("/v1/me", sessionToken);
  expect(session.status).toBe(200);
  expect(session.headers.get("cache-control")).toBe("private, no-store");
  expect(await session.json()).toMatchObject({
    data: { id: expect.any(String), email: expect.any(String) },
  });

  const missing = await get("/v1/me");
  expect(missing.status).toBe(401);
  expect(await missing.json()).toMatchObject({ code: "UNAUTHORIZED" });
  const forged = await get("/v1/me", {
    headers: { Authorization: `Bearer ${forgedSession()}` },
  });
  expect(forged.status).toBe(401);
  expect(await forged.json()).toMatchObject({ code: "UNAUTHORIZED" });
});

test("signed out, /v1 answers its public routes and refuses the rest", async () => {
  const authConfig = await get("/v1/auth/config");
  expect(authConfig.status).toBe(200);

  for (const bearer of [undefined, "not-a-credential", forgedSession()]) {
    const label = bearer ? `bearer ${bearer.slice(0, 16)}` : "no bearer";
    const write = await get("/v1/cards", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({ content: "x" }),
    });
    expect(write.status, label).toBe(401);
  }
});

test("/v1 refuses bad input, unknown routes and the wrong method", async () => {
  const extraField = await apiFetch("/v1/api-keys", sessionToken, {
    method: "POST",
    body: JSON.stringify({ name: "x", unexpected: true }),
  });
  expect(extraField.status).toBe(400);
  expect(await extraField.json()).toMatchObject({ code: "INVALID_INPUT" });

  const wrongMethod = await get("/v1/trash/count", {
    method: "POST",
    headers: { Authorization: `Bearer ${sessionToken}` },
  });
  expect(wrongMethod.status).toBe(404);

  const preflight = await get("/v1/cards", {
    method: "OPTIONS",
    headers: {
      Origin: env.appUrl,
      "Access-Control-Request-Method": "POST",
    },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
});

test("a card the session writes is readable with a key and counted in Trash once deleted", async () => {
  const marker = `session-${Date.now().toString(36)}`;
  const trashCount = async () => {
    const response = await apiFetch("/v1/trash/count", sessionToken);
    expect(response.status).toBe(200);
    return ((await response.json()) as { count: number }).count;
  };
  const inTrashBefore = await trashCount();
  const created = await apiFetch("/v1/cards", sessionToken, {
    method: "POST",
    body: JSON.stringify({ content: `${marker} session note` }),
  });
  expect(created.status).toBe(200);
  const { cardId } = (await created.json()) as { cardId: string };

  const viaKey = await apiFetch(`/v1/cards/${cardId}`, apiKey);
  expect(viaKey.status).toBe(200);
  expect(await viaKey.json()).toMatchObject({
    id: cardId,
    content: `${marker} session note`,
  });

  const trashed = await apiFetch(`/v1/cards/${cardId}`, sessionToken, {
    method: "DELETE",
  });
  expect(trashed.ok).toBe(true);

  expect(await trashCount()).toBe(inTrashBefore + 1);
  // /v1 reads only cards outside Trash.
  const afterTrash = await apiFetch(`/v1/cards/${cardId}`, apiKey);
  expect(afterTrash.status).toBe(404);
});
