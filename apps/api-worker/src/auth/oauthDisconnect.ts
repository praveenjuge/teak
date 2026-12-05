import { MAX_BEARER_LENGTH, parseBearer } from "@teak/convex/shared/bearer";
import { PUBLIC_API_CORS_HEADERS } from "@teak/convex/shared/publicApiHeaders";
import { verifyWorkosConnectTokenSignatureForRevocation } from "@teak/convex/shared/workosConnectTokens";
import { drizzle } from "drizzle-orm/d1";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { vaultFor } from "../vault/userVault";
import { servesWritesFor } from "../writeAccess";
import { checkConsent } from "../writes/account/workos";
import { connectIssuer, connectResources } from "./connect";

// `POST /v1/oauth/disconnect` (Convex's `workos/connectRevocation.ts`): a
// CLI, extension or Raycast Connect grant disconnects itself with its own
// token, expired or not. 204 done, 401 refused, 503 WorkOS unavailable. The
// consent decides whose grant it is; that owner's vault deletes the WorkOS
// app and records the revocation (`disconnectApplication`).

const answer = (status: number) =>
  new Response(null, {
    status,
    headers: { ...PUBLIC_API_CORS_HEADERS, "Cache-Control": "no-store" },
  });

export const serveOAuthDisconnect = async (
  env: Env,
  request: Request
): Promise<Response> => {
  const token = parseBearer(request.headers.get("authorization"));
  if (!token || token.length > MAX_BEARER_LENGTH) {
    return answer(401);
  }
  const issuer = connectIssuer(env);
  const resources = connectResources(env);
  if (!(issuer && resources)) {
    return answer(503);
  }
  let unavailable = false;
  const verified = await verifyWorkosConnectTokenSignatureForRevocation(token, {
    issuer,
    audience: resources.api,
    onUnavailable: () => {
      unavailable = true;
    },
  });
  if (!verified) {
    return answer(unavailable ? 503 : 401);
  }
  const principal = {
    clientId: verified.clientId,
    consentId: verified.consentId,
    workosUserId: verified.workosUserId,
  };
  const checked = await checkConsent(
    { global: drizzle(env.GLOBAL_DB, { schema: globalSchema }) },
    principal
  );
  if (checked.status === "denied") {
    return answer(401);
  }
  if (checked.status === "revoked") {
    return answer(204);
  }
  // An account Convex still serves disconnects there; the edge sends it.
  if (!(await servesWritesFor(env, checked.userId))) {
    return answer(503);
  }
  const done = await vaultFor(env, checked.userId).serveWrite({
    kind: "oauthDisconnect",
    principal,
    requestUrl: request.url,
    teakUserId: checked.userId,
  });
  return answer(done.status);
};
