import { createHash } from "node:crypto";
import { workosResourcesFor } from "@teak/shared/account/workosResources";
import { Effect } from "effect";
import type { AuthDiscovery } from "teak-sdk";
import { runPage } from "../effect/page";
import { runSpec } from "../effect/suite";
import { env } from "../helpers/env";
import { expect, test } from "../helpers/test";
import {
  rejectionOf,
  verifyWorkosConsentJourney,
} from "../helpers/workos-consent";

const issuer = "https://consent-provider.test";
const provider = {
  issuer,
  authorizationEndpoint: `${issuer}/authorize`,
  tokenEndpoint: `${issuer}/token`,
} as AuthDiscovery;
interface Registration {
  challenge?: string;
  consent: string;
  name: string;
  redirect: string;
  resource?: string;
}
for (const failure of [
  "none",
  "revocation-ignored",
  "sibling-revoked",
  "wrong-owner",
  "wrong-audience",
  "pkce-mismatch",
] as const) {
  test(
    failure === "none"
      ? "consent journey preserves ownership, audiences, and per-consent revocation after refresh"
      : `consent journey rejects ${failure}`,
    ({ browser, screen }) =>
      runSpec(
        Effect.gen(function* () {
          const registrations = new Map<string, Registration>();
          const revoked = new Set<string>();
          const observations: {
            path: string;
            resource?: string;
            status?: number;
          }[] = [];
          const originalFetch = globalThis.fetch;
          let nextClient = 0;
          let cardContent: string | undefined;
          const expectedApiKey = "fixture-browser-owner-key";
          const resources = workosResourcesFor(env.mcpUrl);
          const json = (body: unknown, status = 200) =>
            new Response(JSON.stringify(body), {
              status,
              headers: { "Content-Type": "application/json" },
            });
          const grant = (id: string, registered: Registration) => ({
            access_token: `fixture.${Buffer.from(JSON.stringify({ iss: issuer, aud: failure === "wrong-audience" ? "https://wrong-resource.test" : registered.resource, sub: "user_fixture", sid: registered.consent })).toString("base64url")}.signature`,
            refresh_token: `${id}:refresh:${observations.length}`,
          });
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              globalThis.fetch = originalFetch;
            })
          );
          globalThis.fetch = Object.assign(
            (
              input: Parameters<typeof fetch>[0],
              init?: Parameters<typeof fetch>[1]
            ) =>
              runPage(
                Effect.gen(function* () {
                  const request = new Request(input, init);
                  const url = new URL(request.url);
                  const observation: {
                    path: string;
                    resource?: string;
                    status?: number;
                  } = {
                    path: url.pathname,
                  };
                  observations.push(observation);
                  if (
                    url.href ===
                    `${issuer}/.well-known/oauth-authorization-server`
                  ) {
                    return json({
                      issuer,
                      authorization_endpoint: provider.authorizationEndpoint,
                      token_endpoint: provider.tokenEndpoint,
                      registration_endpoint: `${issuer}/register`,
                    });
                  }
                  if (url.href === `${issuer}/register`) {
                    const body = yield* Effect.promise(() => request.json());
                    expect(body.token_endpoint_auth_method).toBe("none");
                    expect(body.grant_types).toEqual([
                      "authorization_code",
                      "refresh_token",
                    ]);
                    const id = `client_fixture${++nextClient}`;
                    registrations.set(id, {
                      name: body.client_name,
                      redirect: body.redirect_uris[0],
                      consent: `app_consent_fixture${nextClient}`,
                    });
                    return json({ client_id: id });
                  }
                  if (url.href === provider.tokenEndpoint) {
                    const form = new URLSearchParams(
                      yield* Effect.promise(() => request.text())
                    );
                    const id = form.get("client_id") ?? "";
                    const registered = registrations.get(id);
                    if (!registered) {
                      return yield* Effect.die(
                        new Error("Unknown token client")
                      );
                    }
                    expect<string | null | undefined>(
                      form.get("resource")
                    ).toBe(registered.resource);
                    if (form.get("grant_type") === "authorization_code") {
                      expect(form.get("code")).toBe(id);
                      expect(form.get("redirect_uri")).toBe(
                        registered.redirect
                      );
                      expect<string | undefined>(
                        createHash("sha256")
                          .update(form.get("code_verifier") ?? "")
                          .digest("base64url")
                      ).toBe(registered.challenge);
                    } else {
                      expect(form.get("grant_type")).toBe("refresh_token");
                      expect(
                        form.get("refresh_token")?.startsWith(`${id}:refresh:`)
                      ).toBe(true);
                    }
                    observation.resource = registered.resource;
                    return json(grant(id, registered));
                  }
                  if (
                    url.href === `${env.apiUrl}/v1/cards` &&
                    request.headers.get("Authorization") ===
                      `Bearer ${expectedApiKey}`
                  ) {
                    expect(request.method).toBe("POST");
                    cardContent = (yield* Effect.promise(() => request.json()))
                      .content;
                    return json({ cardId: "fixture-card" });
                  }
                  if (
                    url.href === `${env.apiUrl}/v1/cards/fixture-card` &&
                    request.headers.get("Authorization") ===
                      `Bearer ${expectedApiKey}`
                  ) {
                    expect(request.method).toBe("DELETE");
                    cardContent = undefined;
                    return json({ success: true });
                  }
                  if (
                    url.href === `${env.apiUrl}/v1/tags` ||
                    url.href === `${env.apiUrl}/v1/cards/fixture-card` ||
                    url.href === env.mcpUrl
                  ) {
                    const bearer =
                      request.headers
                        .get("Authorization")
                        ?.replace(/^Bearer /, "") ?? "";
                    const claims = JSON.parse(
                      Buffer.from(bearer.split(".")[1], "base64url").toString()
                    );
                    const resource =
                      url.href === env.mcpUrl ? resources.mcp : resources.api;
                    const allowed =
                      claims.aud === resource &&
                      (failure === "revocation-ignored" ||
                        !revoked.has(claims.sid));
                    observation.status = allowed ? 200 : 401;
                    observation.resource = claims.aud;
                    if (!allowed) {
                      return json({ error: "unauthorized" }, 401);
                    }
                    if (url.href !== env.mcpUrl) {
                      return json(
                        url.pathname.endsWith("/fixture-card")
                          ? {
                              content:
                                failure === "wrong-owner"
                                  ? "different-vault"
                                  : cardContent,
                            }
                          : { tags: [] }
                      );
                    }
                    if (request.method === "GET") {
                      return new Response(null, { status: 405 });
                    }
                    if (request.method === "DELETE") {
                      return new Response(null, { status: 200 });
                    }
                    const message = yield* Effect.promise(() => request.json());
                    if (!("id" in message)) {
                      return new Response(null, { status: 202 });
                    }
                    let result: unknown;
                    if (message.method === "initialize") {
                      result = {
                        protocolVersion: message.params.protocolVersion,
                        capabilities: { tools: {} },
                        serverInfo: { name: "boundary", version: "1" },
                      };
                    } else if (message.method === "tools/call") {
                      expect(message.params.name).toBe("teak_v1_get_card");
                      expect(message.params.arguments.cardId).toBe(
                        "fixture-card"
                      );
                      result = {
                        content: [{ type: "text", text: cardContent }],
                        structuredContent: { content: cardContent },
                      };
                    } else {
                      expect(message.method).toBe("tools/list");
                      result = {
                        tools: [
                          {
                            name: "list_cards",
                            inputSchema: { type: "object", properties: {} },
                          },
                        ],
                      };
                    }
                    return json({ jsonrpc: "2.0", id: message.id, result });
                  }
                  return yield* Effect.die(
                    new Error(`Unexpected external request ${url.href}`)
                  );
                })
              ),
            { preconnect: originalFetch.preconnect }
          );
          yield* Effect.promise(() =>
            browser.route(
              /^https:\/\/consent-provider\.test\/authorize\?/,
              (route) =>
                runPage(
                  Effect.gen(function* () {
                    const params = new URL(route.request.url).searchParams;
                    const id = params.get("client_id") ?? "";
                    const registered = registrations.get(id);
                    if (!registered) {
                      return yield* Effect.die(
                        new Error("Unknown authorization client")
                      );
                    }
                    expect(params.get("code_challenge_method")).toBe("S256");
                    expect(params.get("scope")).toBe(
                      "openid profile email offline_access"
                    );
                    expect(params.get("redirect_uri")).toBe(
                      registered.redirect
                    );
                    registered.challenge =
                      failure === "pkce-mismatch"
                        ? "different-challenge"
                        : (params.get("code_challenge") ?? "");
                    registered.resource = params.get("resource") ?? "";
                    const callback = new URL(registered.redirect);
                    callback.search = new URLSearchParams({
                      code: id,
                      state: params.get("state") ?? "",
                    }).toString();
                    yield* Effect.promise(() =>
                      route.fulfill({
                        contentType: "text/html",
                        body: `<p>${registered.name} would like access to your account</p><p>Confirmation of your identity</p><p>Your email address</p><a role="button" href="${callback.href}">Allow access</a>`,
                      })
                    );
                  })
                )
            )
          );
          yield* Effect.promise(() =>
            browser.route(`${env.appUrl}/settings/security`, (route) =>
              runPage(
                Effect.gen(function* () {
                  const rows = [...registrations.values()]
                    .map(
                      (r) =>
                        `<div data-testid="connection-${r.consent}"><button onclick="ask(this,'${r.consent}')">Disconnect</button></div>`
                    )
                    .join("");
                  yield* Effect.promise(() =>
                    route.fulfill({
                      contentType: "text/html",
                      body: `<!doctype html><html lang="en"><title>Security</title><div data-slot="settings-content"><section aria-label="Devices"><p>This device</p></section><section aria-label="Connected apps">${rows}</section></div><div role="alertdialog" aria-label="Disconnect app?" hidden><button onclick="this.parentElement.hidden=true">Cancel</button><button onclick="disconnect(this.parentElement)">Disconnect</button></div><script>let pending;function ask(button,id){pending={button,id};document.querySelector('[role=alertdialog]').hidden=false}async function disconnect(confirm){confirm.hidden=true;await fetch('${env.appUrl}/fixture/disconnect/'+pending.id,{method:'POST'});pending.button.parentElement.remove()}</script>`,
                    })
                  );
                })
              )
            )
          );
          yield* Effect.promise(() =>
            browser.route(`${env.appUrl}/fixture/disconnect/*`, (route) =>
              runPage(
                Effect.gen(function* () {
                  revoked.add(
                    new URL(route.request.url).pathname.split("/").at(-1)!
                  );
                  if (failure === "sibling-revoked") {
                    for (const registration of registrations.values()) {
                      revoked.add(registration.consent);
                    }
                  }
                  yield* Effect.promise(() => route.fulfill({ status: 204 }));
                })
              )
            )
          );
          const journey = verifyWorkosConsentJourney(
            { browser, screen },
            { ...provider, resource: resources.mcp },
            expectedApiKey
          );
          if (failure !== "none") {
            expect(yield* rejectionOf(journey)).toMatch(
              failure === "sibling-revoked"
                ? /401|unauthorized/i
                : /expect|Expected/
            );
            expect(cardContent).toBeUndefined();
            return;
          }
          yield* journey;
          expect(cardContent).toBeUndefined();
          expect(registrations.size).toBe(2);
          expect(revoked.size).toBe(2);
          expect(observations.filter((r) => r.path === "/token")).toHaveLength(
            4
          );
          expect(observations.filter((r) => r.status === 401)).toHaveLength(6);
        })
      )
  );
}
