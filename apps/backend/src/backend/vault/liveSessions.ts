import type { PublicApiOperationId } from "@teak/api/contract";
import { LIVE_SESSION_HEADER } from "@teak/api/live";
import { Clock, Effect, Option, Schema } from "effect";
import type { ReadResponse } from "../reads/appApi";
import type { SessionCaller, VaultDb } from "../reads/context";
import type { ReadCall } from "../reads/serve";
import { respond, v1Json } from "../reads/v1/envelope";
import type { WriteCall } from "../writes/serve";
import { readMeta, writeMeta } from "./meta";

// Which app sessions may still use the vault. An access token outlives its
// session a little, and a socket's is only checked when it opens, so the vault
// keeps the last sign-outs from Settings' devices: they end the live and sync
// sockets open now, and refuse older tokens' requests and new sockets.

export const LiveSession = Schema.Struct({
  id: Schema.String,
  /** When its access token was made, ms. */
  issuedAt: Schema.Number,
});

export type LiveSession = typeof LiveSession.Type;

const SignOut = Schema.Struct({
  at: Schema.Number,
  /** The one session signed out, or with `others`, the one that wasn't. */
  id: Schema.String,
  others: Schema.Boolean,
});

type SignOut = Omit<typeof SignOut.Type, "at">;

const SIGN_OUTS_KEY = "live_sign_outs";

/** Longer than any access token lasts. */
const SIGN_OUT_KEPT_MS = 24 * 60 * 60 * 1000;

const sessionJson = Schema.fromJsonString(LiveSession);
const signOutsJson = Schema.fromJsonString(Schema.Array(SignOut));

export const liveSessionOf = (session: SessionCaller): LiveSession => {
  const { iat } = session.claims;
  return {
    id: session.sessionId,
    issuedAt: typeof iat === "number" ? iat * 1000 : 0,
  };
};

/** The session the Worker handed over with an upgrade, if there is one. */
export const handedSession = (headers: Headers): LiveSession | null =>
  Option.getOrNull(
    Schema.decodeUnknownOption(sessionJson)(headers.get(LIVE_SESSION_HEADER))
  );

export const endsSession = (signOut: SignOut, id: string): boolean =>
  signOut.others ? id !== signOut.id : id === signOut.id;

/** What a `/v1` write signs out, if that's what it does. */
export const signOutOf = (
  call: Extract<WriteCall, { kind: "v1" }>
): SignOut | null => {
  const { sessionId } = call.input.params;
  if (call.operationId === "revokeSession" && sessionId) {
    return { id: sessionId, others: false };
  }
  return call.operationId === "revokeOtherSessions" && call.session
    ? { id: call.session.sessionId, others: true }
    : null;
};

const REVOKES_ACCESS: ReadonlySet<PublicApiOperationId> = new Set([
  "disconnectConnection",
  "revokeAllApiKeys",
  "revokeApiKey",
  "rotateApiKey",
]);

/**
 * The sockets a write ends, by their session; null when it ends none. A revoked
 * key or connected app ends every socket without a session: the others
 * reconnect, and the revoked one is refused.
 */
export const socketsEndedBy = (
  call: WriteCall
): ((session: string | undefined) => boolean) | null => {
  if (call.kind === "oauthDisconnect" || REVOKES_ACCESS.has(call.operationId)) {
    return (session) => session === undefined;
  }
  const signOut = signOutOf(call);
  return (
    signOut &&
    ((session) => session !== undefined && endsSession(signOut, session))
  );
};

const signOuts = (vault: Pick<VaultDb, "sql">) =>
  Effect.map(readMeta(vault, SIGN_OUTS_KEY), (kept) =>
    Option.getOrElse(Schema.decodeUnknownOption(signOutsJson)(kept), () => [])
  );

export const noteSignOut = Effect.fnUntraced(function* (
  vault: Pick<VaultDb, "sql">,
  signOut: SignOut
) {
  const at = yield* Clock.currentTimeMillis;
  const recent = (yield* signOuts(vault)).filter(
    (earlier) => at - earlier.at < SIGN_OUT_KEPT_MS
  );
  yield* writeMeta(
    vault,
    SIGN_OUTS_KEY,
    JSON.stringify([...recent, { ...signOut, at }])
  );
});

/** Tokens carry whole seconds: one from the sign-out's own second is newer. */
export const isSignedOut = (
  vault: Pick<VaultDb, "sql">,
  session: LiveSession
) =>
  Effect.map(signOuts(vault), (kept) =>
    kept.some(
      (signOut) =>
        endsSession(signOut, session.id) &&
        session.issuedAt + 1000 <= signOut.at
    )
  );

/**
 * `work`, unless the call's session has signed out. The refusal is an expired
 * token's, so an app tries a new token, which a signed-out device can't get.
 */
export const signedInOnly = <E, R>(
  vault: Pick<VaultDb, "sql">,
  call: ReadCall | WriteCall,
  work: Effect.Effect<ReadResponse, E, R>
) =>
  call.kind !== "v1" || call.session === null
    ? work
    : Effect.flatMap(
        isSignedOut(vault, liveSessionOf(call.session)),
        (signedOut) =>
          signedOut
            ? Effect.succeed(
                respond(
                  v1Json(401, {
                    code: "UNAUTHORIZED",
                    error: "Invalid or expired access token",
                  })
                )
              )
            : work
      );
