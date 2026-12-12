import { createHash, randomBytes } from "node:crypto";
import { readResponseTextWithinLimit } from "@teak/api/boundedResponse";
import { workosResourcesFor } from "@teak/shared/workosResources";
import { Effect, flow } from "effect";
import { type AuthDiscovery, validateOAuthUrl } from "teak-sdk";
import { runSpec } from "../effect/suite";
import { apiRequest, requestWeb } from "./api";
import { openSecurityEffect } from "./app";
import { connectMcp, connectMcpEffect } from "./mcp";
import { expect, type Surface } from "./test";

interface Grant {
  accessToken: string;
  clientId: string;
  consentId: string;
  refreshToken: string;
  resource: string;
}

const readJson = Effect.fn("readJson")(
  function* (url: string, init?: RequestInit) {
    const response = yield* requestWeb(validateOAuthUrl(url).href, {
      ...init,
      redirect: "error",
    });
    expect(response.ok, `OAuth response status ${response.status}`).toBe(true);
    const text = yield* readResponseTextWithinLimit(response, 64 * 1024);
    expect(text, "OAuth response exceeded the size limit").not.toBeNull();
    if (text === null) {
      throw new Error("OAuth response exceeded the size limit");
    }
    const payload: unknown = JSON.parse(text);
    expect(payload).toBeTruthy();
    expect(typeof payload).toBe("object");
    expect(Array.isArray(payload)).toBe(false);
    return payload as Record<string, unknown>;
  },
  (effect) => Effect.timeout(effect, "15 seconds")
);

function claims(
  accessToken: string,
  provider: AuthDiscovery,
  resource: string
) {
  const payload = JSON.parse(
    Buffer.from(accessToken.split(".")[1], "base64url").toString()
  ) as Record<string, unknown>;
  expect(payload.iss).toBe(provider.issuer);
  expect(payload.aud).toBe(resource);
  expect(payload.sub).toMatch(/^user_[A-Za-z0-9]+$/);
  expect(payload.sid).toMatch(/^app_consent_[A-Za-z0-9]+$/);
  return payload.sid as string;
}

function token(provider: AuthDiscovery, form: Record<string, string>) {
  return readJson(provider.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });
}

const refresh = Effect.fn("refresh")(function* (
  provider: AuthDiscovery,
  grant: Grant
) {
  const result = yield* token(provider, {
    client_id: grant.clientId,
    grant_type: "refresh_token",
    refresh_token: grant.refreshToken,
    resource: grant.resource,
  });
  expect(typeof result.access_token).toBe("string");
  expect(typeof result.refresh_token).toBe("string");
  const consentId = claims(
    result.access_token as string,
    provider,
    grant.resource
  );
  expect(consentId).toBe(grant.consentId);
  return {
    ...grant,
    accessToken: result.access_token as string,
    refreshToken: result.refresh_token as string,
  };
});

/**
 * The message a promise rejects with; fails when it resolves. e2e's `expect`
 * has no `rejects.toThrow`, so callers match this message instead.
 */
const rejection = (promise: Promise<unknown>) =>
  Effect.tryPromise({
    try: () => promise,
    catch: (error) => (error instanceof Error ? error.message : String(error)),
  }).pipe(
    Effect.matchEffect({
      onFailure: Effect.succeed,
      onSuccess: () =>
        Effect.die(
          new Error("Expected the promise to reject, but it resolved")
        ),
    })
  );
export const rejectionOf = flow(rejection, Effect.runPromise);

const authorize = Effect.fn("authorize")(function* (
  { browser, screen }: Surface,
  provider: AuthDiscovery,
  registrationEndpoint: string,
  resource: string
) {
  const marker = randomBytes(8).toString("hex");
  const clientName = `Teak security test ${marker}`;
  const redirectUri = `https://oauth-e2e.invalid/callback/${marker}`;
  const registration = yield* readJson(registrationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: clientName,
      grant_types: ["authorization_code", "refresh_token"],
      redirect_uris: [redirectUri],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(typeof registration.client_id).toBe("string");
  const clientId = registration.client_id as string;
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(24).toString("base64url");
  const authorizeUrl = new URL(provider.authorizationEndpoint);
  authorizeUrl.search = new URLSearchParams({
    client_id: clientId,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    redirect_uri: redirectUri,
    resource,
    response_type: "code",
    scope: "openid profile email offline_access",
    state,
  }).toString();
  let callback: URL | undefined;
  const callbackRoute = `${redirectUri}*`;
  yield* Effect.acquireRelease(
    Effect.promise(() =>
      browser.route(callbackRoute, (route) => {
        callback = new URL(route.request.url);
        return route.fulfill({ body: "OAuth callback received", status: 200 });
      })
    ),
    () => Effect.promise(() => browser.unroute(callbackRoute))
  );
  yield* Effect.promise(() => browser.goto(authorizeUrl.href));
  yield* Effect.promise(() =>
    expect(
      screen.getByText(`${clientName} would like access to your account`, {
        exact: false,
      })
    ).toBeVisible()
  );
  yield* Effect.promise(() =>
    expect(screen.getByText("Confirmation of your identity")).toBeVisible()
  );
  yield* Effect.promise(() =>
    expect(screen.getByText("Your email address")).toBeVisible()
  );
  yield* Effect.promise(() =>
    screen.getByRole("button", "Allow access").click()
  );
  yield* Effect.promise(() =>
    expect.poll(() => callback?.searchParams.get("state")).toBe(state)
  );
  const code = callback?.searchParams.get("code");
  expect(code).toBeTruthy();
  if (!code) {
    throw new Error("OAuth callback had no authorization code");
  }
  const result = yield* token(provider, {
    client_id: clientId,
    code,
    code_verifier: verifier,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
    resource,
  });
  expect(typeof result.access_token).toBe("string");
  expect(typeof result.refresh_token).toBe("string");
  return {
    accessToken: result.access_token as string,
    clientId,
    consentId: claims(result.access_token as string, provider, resource),
    refreshToken: result.refresh_token as string,
    resource,
  };
}, Effect.scoped);

const consentJourney = Effect.fn("verifyWorkosConsentJourney")(function* (
  surface: Surface,
  provider: AuthDiscovery,
  expectedApiKey: string
) {
  const metadataUrl = new URL(provider.issuer);
  metadataUrl.pathname = `/.well-known/oauth-authorization-server${metadataUrl.pathname.replace(/\/$/, "")}`;
  const metadata = yield* readJson(metadataUrl.href);
  expect(metadata.issuer).toBe(provider.issuer);
  expect(metadata.authorization_endpoint).toBe(provider.authorizationEndpoint);
  expect(metadata.token_endpoint).toBe(provider.tokenEndpoint);
  const registrationEndpoint = validateOAuthUrl(
    metadata.registration_endpoint
  ).href;
  expect(new URL(registrationEndpoint).origin).toBe(
    new URL(provider.issuer).origin
  );

  const resources = workosResourcesFor(provider.resource);
  const apiGrant = yield* authorize(
    surface,
    provider,
    registrationEndpoint,
    resources.api
  );
  const mcpGrant = yield* authorize(
    surface,
    provider,
    registrationEndpoint,
    resources.mcp
  );
  expect(apiGrant.consentId).not.toBe(mcpGrant.consentId);
  expect((yield* apiRequest("/v1/tags", apiGrant.accessToken)).status).toBe(
    200
  );
  expect(yield* rejection(connectMcp(apiGrant.accessToken, "legacy"))).toMatch(
    /401|unauthorized/i
  );
  expect((yield* apiRequest("/v1/tags", mcpGrant.accessToken)).status).toBe(
    401
  );
  const mcp = yield* Effect.acquireRelease(
    connectMcpEffect(mcpGrant.accessToken, "legacy"),
    (client) => Effect.promise(() => client.close())
  );
  const marker = `consent-owner-${randomBytes(24).toString("hex")}`;
  const created = yield* apiRequest("/v1/cards", expectedApiKey, {
    method: "POST",
    body: JSON.stringify({ content: marker }),
  });
  expect(created.status).toBe(200);
  const owned = yield* Effect.promise(() => created.json());
  expect(typeof owned.cardId).toBe("string");
  const ownedCardId = owned.cardId as string;
  yield* Effect.addFinalizer(() =>
    apiRequest(`/v1/cards/${ownedCardId}`, expectedApiKey, {
      method: "DELETE",
    }).pipe(
      Effect.tap((answer) =>
        Effect.sync(() => {
          expect(answer.status).toBe(200);
        })
      ),
      Effect.orDie
    )
  );
  const restCard = yield* apiRequest(
    `/v1/cards/${ownedCardId}`,
    apiGrant.accessToken
  );
  expect(restCard.status).toBe(200);
  expect(yield* Effect.promise(() => restCard.json())).toMatchObject({
    content: marker,
  });
  const mcpCard = yield* Effect.promise(() =>
    mcp.callTool({
      name: "teak_v1_get_card",
      arguments: { cardId: ownedCardId },
    })
  );
  expect(mcpCard.isError).not.toBe(true);
  expect(mcpCard.structuredContent).toMatchObject({ content: marker });
  expect(
    (yield* Effect.promise(() => mcp.listTools())).tools.length
  ).toBeGreaterThan(0);
  const security = yield* openSecurityEffect(surface);
  const apiRow = security.getByTestId(`connection-${apiGrant.consentId}`);
  const mcpRow = security.getByTestId(`connection-${mcpGrant.consentId}`);
  yield* Effect.promise(() => expect(apiRow).toBeVisible());
  yield* Effect.promise(() => expect(mcpRow).toBeVisible());
  yield* Effect.promise(() =>
    apiRow.getByRole("button", "Disconnect", { exact: false }).click()
  );
  yield* Effect.promise(() =>
    surface.screen
      .getByRole("alertdialog")
      .getByRole("button", "Disconnect")
      .click()
  );
  yield* Effect.promise(() => expect(apiRow).toHaveCount(0));
  expect((yield* apiRequest("/v1/tags", apiGrant.accessToken)).status).toBe(
    401
  );
  const deniedRefresh = yield* refresh(provider, apiGrant);
  expect(
    (yield* apiRequest("/v1/tags", deniedRefresh.accessToken)).status
  ).toBe(401);
  yield* Effect.promise(() => expect(mcpRow).toBeVisible());
  expect(
    (yield* Effect.promise(() => mcp.listTools())).tools.length
  ).toBeGreaterThan(0);
  yield* Effect.promise(() =>
    mcpRow.getByRole("button", "Disconnect", { exact: false }).click()
  );
  yield* Effect.promise(() =>
    surface.screen
      .getByRole("alertdialog")
      .getByRole("button", "Disconnect")
      .click()
  );
  yield* Effect.promise(() => expect(mcpRow).toHaveCount(0));
  expect(yield* rejection(mcp.listTools())).toMatch(/401|unauthorized/i);
  const deniedMcpRefresh = yield* refresh(provider, mcpGrant);
  expect(
    yield* rejection(connectMcp(deniedMcpRefresh.accessToken, "legacy"))
  ).toMatch(/401|unauthorized/i);
});
export const verifyWorkosConsentJourney = flow(consentJourney, runSpec);
