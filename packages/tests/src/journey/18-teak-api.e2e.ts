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

const appCall = (name: string, body: unknown = {}, bearer?: string) =>
  get(`/app/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify(body),
  });

const FORGED_BEARERS = {
  "a made-up bearer": () => "aaa.bbb.ccc",
  "a real token with its signature changed": () =>
    `${sessionToken.slice(0, -5)}AAAAA`,
};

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

test("/app/session answers only a genuine session token", async () => {
  const session = await get("/app/session", {
    headers: { Authorization: `Bearer ${sessionToken}` },
  });
  expect(session.status).toBe(200);
  expect(session.headers.get("cache-control")).toBe("private, no-store");
  expect(await session.json()).toEqual({
    workosUserId: expect.stringMatching(/^user_/),
    sessionId: expect.any(String),
    emailVerified: true,
  });

  const unauthenticated = { code: "UNAUTHENTICATED" };
  const missing = await get("/app/session");
  expect(missing.status).toBe(401);
  expect(await missing.json()).toMatchObject(unauthenticated);
  for (const [label, bearer] of Object.entries(FORGED_BEARERS)) {
    const forged = await get("/app/session", {
      headers: { Authorization: `Bearer ${bearer()}` },
    });
    expect(forged.status, label).toBe(401);
    expect(await forged.json(), label).toMatchObject(unauthenticated);
  }
});

test("app functions keep their own signed-out answers", async () => {
  const authMode = await appCall("auth/getAuthMode");
  expect(authMode.status).toBe(200);
  expect(await authMode.json()).toMatchObject({ primary: "workos" });

  for (const bearer of [undefined, FORGED_BEARERS["a made-up bearer"]()]) {
    const label = bearer ? "made-up bearer" : "no bearer";
    const user = await appCall("auth/getCurrentUser", {}, bearer);
    expect(user.status, label).toBe(200);
    expect(await user.json(), label).toBeNull();

    const write = await appCall("cards/createCard", { content: "x" }, bearer);
    expect(write.status, label).toBe(401);
    expect(await write.json(), label).toMatchObject({
      code: "UNAUTHENTICATED",
      data: { code: "UNAUTHENTICATED" },
    });
  }
});

test("app API refuses bad arguments and unlisted functions", async () => {
  const missingArg = await appCall("cards/getCard", {}, sessionToken);
  expect(missingArg.status).toBe(400);
  const missing = await missingArg.json();
  expect(missing.code).toBe("INVALID_INPUT");
  expect(missing.error).toContain("id");

  const extraArg = await appCall(
    "cards/trashCount",
    { unexpected: true },
    sessionToken
  );
  expect(extraArg.status).toBe(400);
  expect(await extraArg.json()).toMatchObject({ code: "INVALID_INPUT" });

  const unlisted = await appCall("admin/deleteEverything", {}, sessionToken);
  expect(unlisted.status).toBe(404);
  expect(await unlisted.json()).toMatchObject({ code: "NOT_FOUND" });

  const wrongMethod = await get("/app/cards/trashCount", {
    headers: { Authorization: `Bearer ${sessionToken}` },
  });
  expect(wrongMethod.status).toBe(404);
  expect(await wrongMethod.json()).toEqual({
    code: "NOT_FOUND",
    error: "No such route",
  });

  const preflight = await get("/app/cards/trashCount", {
    method: "OPTIONS",
    headers: {
      Origin: env.appUrl,
      "Access-Control-Request-Method": "POST",
    },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
});

test("a card written through the app API is readable through /v1 and trashed by updateCardField", async () => {
  const marker = `appapi-${Date.now().toString(36)}`;
  const trashCount = async () => {
    const response = await appCall("cards/trashCount", {}, sessionToken);
    expect(response.status).toBe(200);
    return ((await response.json()) as { count: number }).count;
  };
  const inTrashBefore = await trashCount();
  const created = await appCall(
    "cards/createCard",
    { content: `${marker} app api note` },
    sessionToken
  );
  expect(created.status).toBe(200);
  const cardId = (await created.json()) as string;
  expect(cardId).toEqual(expect.any(String));

  const viaV1 = await apiFetch(`/v1/cards/${cardId}`, apiKey);
  expect(viaV1.status).toBe(200);
  expect(await viaV1.json()).toMatchObject({
    id: cardId,
    content: `${marker} app api note`,
  });

  const trashed = await appCall(
    "cards/updateCardField",
    { cardId, field: "delete" },
    sessionToken
  );
  expect(trashed.status).toBe(200);
  expect(await trashed.json()).toBeNull();

  expect(await trashCount()).toBe(inTrashBefore + 1);
  // /v1 reads only cards outside Trash.
  const afterTrash = await apiFetch(`/v1/cards/${cardId}`, apiKey);
  expect(afterTrash.status).toBe(404);
});
