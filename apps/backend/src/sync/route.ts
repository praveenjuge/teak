import { liveTokenOf } from "@teak/api/live";
import { SYNC_CALLER_HEADER } from "@teak/api/sync";
import { Effect } from "effect";
import type { KeySet } from "../backend/auth/jwksCache";
import { invalidAuthLimit } from "../backend/auth/rateLimits";
import { authorizedCaller } from "../backend/auth/v1Caller";
import type { Env } from "../backend/env";
import { liveSessionOf } from "../backend/vault/liveSessions";
import { answerJson } from "../boundary/route";
import { Vaults } from "../services";
import type { SyncCaller } from "./vaultSync";

// `GET /app/sync`: the offline sync socket. Its credential comes as a
// `teak-auth.<token>` subprotocol and is checked as `/v1` checks a bearer. The
// checked caller goes to the vault in `SYNC_CALLER_HEADER`, which only this
// route sets.

const errorBody = (code: string, error: string) => ({ code, error });

export const syncSocket = Effect.fn("sync.socket")(function* (
  request: Request,
  env: Env,
  keySet: KeySet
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
  const checking = new Headers(request.headers);
  checking.set("Authorization", `Bearer ${token}`);
  const caller = yield* authorizedCaller(
    env,
    new Request(request.url, { headers: checking }),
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
  const handed: SyncCaller = {
    cardSource: caller.cardSource,
    ...(caller.session ? { session: liveSessionOf(caller.session) } : {}),
    teakUserId: caller.teakUserId,
  };
  const headers = new Headers(request.headers);
  headers.set(SYNC_CALLER_HEADER, JSON.stringify(handed));
  const vaults = yield* Vaults;
  return yield* vaults
    .call(caller.teakUserId, (vault) =>
      vault.fetch(new Request(request.url, { headers }))
    )
    .pipe(Effect.orDie);
});
