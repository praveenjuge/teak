import { liveTokenOf } from "@teak/api/live";
import { Effect } from "effect";
import type { JWTVerifyGetKey } from "jose";
import { answerJson } from "../boundary/route";
import { Vaults } from "../services";
import { invalidAuthLimit } from "./auth/rateLimits";
import { authorizedCaller } from "./auth/v1Caller";
import type { Env } from "./env";

// `GET /app/live`: the live library socket (`@teak/api/live`). A browser
// can't set headers on a WebSocket, so the caller's credential comes as a
// `teak-auth.<token>` subprotocol; it is checked as `/v1` checks a bearer,
// then the upgrade goes to the caller's vault (`vault/live.ts`), which holds
// the socket.

const errorBody = (code: string, error: string) => ({ code, error });

export const liveSocket = Effect.fn("live.socket")(function* (
  request: Request,
  env: Env,
  keySet: JWTVerifyGetKey
) {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return yield* answerJson(
      errorBody("UPGRADE_REQUIRED", "Open this route as a WebSocket"),
      426
    );
  }
  const token = liveTokenOf(request.headers.get("Sec-WebSocket-Protocol"));
  if (!token) {
    return yield* answerJson(
      errorBody("UNAUTHORIZED", "Missing credential subprotocol"),
      401
    );
  }
  const headers = new Headers(request.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const caller = yield* authorizedCaller(
    env,
    new Request(request.url, { headers }),
    "api",
    { keySet }
  ).pipe(Effect.orDie);
  if (!("teakUserId" in caller)) {
    const limited =
      caller.status === 401
        ? yield* invalidAuthLimit(env, null).pipe(Effect.orDie)
        : null;
    const refusal = limited ?? caller;
    return yield* answerJson(refusal.body, refusal.status, refusal.headers);
  }
  const vaults = yield* Vaults;
  return yield* vaults
    .call(caller.teakUserId, (vault) => vault.fetch(request))
    .pipe(Effect.orDie);
});
