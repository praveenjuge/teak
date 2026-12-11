import { MAX_BEARER_LENGTH, parseBearer } from "@teak/shared/bearer";
import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/publicApiHeaders";
import { Effect, Layer } from "effect";
import { GlobalDatabase, Vaults } from "../../services";
import { consentCheck } from "../account/workos";
import { runRejectingAsThrown } from "../background/causeMessage";
import type { Env } from "../env";
import { connectIssuer, connectResources } from "./connect";
import { revocableConnectTokenPrincipal } from "./workosConnectTokens";

// `POST /v1/oauth/disconnect`: a CLI, extension or Raycast Connect grant
// disconnects itself with its own token, expired or not. 204 done, 401 refused, 503 WorkOS unavailable. The
// consent decides whose grant it is; that owner's vault deletes the WorkOS
// app and records the revocation (`disconnectApplication`).

const answer = (status: number) =>
  new Response(null, {
    status,
    headers: { ...PUBLIC_API_CORS_HEADERS, "Cache-Control": "no-store" },
  });

export const oauthDisconnect = Effect.fn("auth.oauthDisconnect")(function* (
  env: Env,
  request: Request
) {
  const token = parseBearer(request.headers.get("authorization"));
  if (!token || token.length > MAX_BEARER_LENGTH) {
    return answer(401);
  }
  const issuer = connectIssuer(env);
  const resources = connectResources(env);
  if (!(issuer && resources)) {
    return answer(503);
  }
  const verified = yield* revocableConnectTokenPrincipal(token, {
    issuer,
    audience: resources.api,
  });
  if (verified.status === "refused") {
    return answer(verified.reason === "jwks_unavailable" ? 503 : 401);
  }
  const principal = {
    clientId: verified.principal.clientId,
    consentId: verified.principal.consentId,
    workosUserId: verified.principal.workosUserId,
  };
  const global = yield* GlobalDatabase;
  const checked = yield* consentCheck({ global: global.db }, principal);
  if (checked.status === "denied") {
    return answer(401);
  }
  if (checked.status === "revoked") {
    return answer(204);
  }
  const vaults = yield* Vaults;
  const done = yield* vaults.call(checked.userId, (vault) =>
    vault.serveWrite({
      kind: "oauthDisconnect",
      principal,
      requestUrl: request.url,
      teakUserId: checked.userId,
    })
  );
  return answer(done.status);
});

/** `oauthDisconnect` as a Promise that rejects as D1 or the vault threw. */
export const serveOAuthDisconnect = (
  env: Env,
  request: Request
): Promise<Response> =>
  runRejectingAsThrown(
    oauthDisconnect(env, request).pipe(
      Effect.provide(
        Layer.merge(
          GlobalDatabase.layer(env.GLOBAL_DB),
          Vaults.layer(env.USER_VAULT)
        )
      )
    )
  );
