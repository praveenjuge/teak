import { LIVE_SESSION_HEADER, liveTokenOf } from "@teak/api/live";
import { Effect } from "effect";
import { answerJson } from "../boundary/route";
import { wakeLinkFetcher } from "../media/linkFetcher";
import { Containers, Vaults } from "../services";
import type { KeySet } from "./auth/jwksCache";
import { invalidAuthLimit } from "./auth/rateLimits";
import { authorizedCaller } from "./auth/v1Caller";
import type { Env } from "./env";
import { liveSessionOf } from "./vault/liveSessions";

// `GET /app/live`: the live library socket. A browser can't set headers on a
// WebSocket, so the credential comes as a `teak-auth.<token>` subprotocol. Only
// this route sets `LIVE_SESSION_HEADER`: a Teak app's socket may get cards, not
// only their ids.

const errorBody = (code: string, error: string) => ({ code, error });

export const liveSocket = Effect.fn("live.socket")(function* (
  request: Request,
  env: Env,
  keySet: KeySet,
  ctx: { waitUntil: (promise: Promise<unknown>) => void }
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
  const handed = new Headers(request.headers);
  handed.delete(LIVE_SESSION_HEADER);
  if (caller.session) {
    handed.set(
      LIVE_SESSION_HEADER,
      JSON.stringify(liveSessionOf(caller.session))
    );
  }
  const vaults = yield* Vaults;
  const answered = yield* vaults
    .call(caller.teakUserId, (vault) =>
      vault.fetch(new Request(request, { headers: handed }))
    )
    .pipe(Effect.orDie);
  // Someone opened a Teak app, and may save a link in the next moments. The
  // vault refuses a session that has since signed out.
  if (caller.session && answered.status === 101) {
    const containers = yield* Containers;
    ctx.waitUntil(
      Effect.runPromise(
        Effect.provideService(wakeLinkFetcher, Containers, containers)
      )
    );
  }
  return answered;
});
