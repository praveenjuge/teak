import { Clock, Data, Effect, Fiber, FiberSet, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  setAppApiSessionRejectedHandler,
  setAppApiTokenSource,
  type TokenSource,
} from "./appApi";
import { SESSION_TOKEN_PATH } from "./authUrls";
import { onlineRetry } from "./onlineRetry";
import { listen } from "./scoped";
import { type PageSession, sessionAtom } from "./sessionAtom";

/**
 * Keeps the page's access token fresh. WorkOS tokens last minutes, so the
 * page asks the Worker for a new one (`server/sessionToken.ts`, which renews
 * the session cookie) shortly before the old one ends, when the person comes
 * back to the tab, and when the backend refuses the one it has. The app API
 * takes its tokens from here (`setAppApiTokenSource`).
 */

/** No new token: the network failed, or the server answered without one. */
class NoToken extends Data.TaggedError("NoToken")<{
  readonly reason: "offline" | "refused";
}> {}

const TokenAnswer = Schema.Struct({ token: Schema.NullOr(Schema.String) });

const RENEW_TIMEOUT = "8 seconds";
const REFUSALS_BEFORE_SIGN_OUT = 3;
const RETRY_AFTER_SECONDS = 300;
const MIN_DELAY_SECONDS = 15;

// Unlike a global timeout, this one says nothing about the network.
const refused = new NoToken({ reason: "refused" });

const askForToken: Effect.Effect<string | null, NoToken> = Effect.suspend(() =>
  HttpClient.post(SESSION_TOKEN_PATH).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(TokenAnswer)),
    Effect.map(({ token }) => token),
    Effect.mapError((error) =>
      error._tag === "HttpClientError" && error.reason._tag === "TransportError"
        ? new NoToken({ reason: "offline" })
        : refused
    ),
    Effect.timeoutOrElse({
      duration: RENEW_TIMEOUT,
      orElse: () => Effect.fail(refused),
    }),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch)
  )
);

const Claims = Schema.StringFromBase64Url.pipe(
  Schema.decodeTo(
    Schema.fromJsonString(
      Schema.Struct({
        exp: Schema.Finite,
        iat: Schema.optional(Schema.Finite),
        sub: Schema.optional(Schema.String),
      })
    )
  )
);

/** Whose a token is, and when it was made and ends (seconds), if it says. */
const claimsOf = (token: string) =>
  Schema.decodeUnknownOption(Claims)(token.split(".")[1]).pipe(
    Option.getOrUndefined
  );

// Renew a minute early, or 30 s for a token that lasts 5 minutes or less.
const marginOf = (lifetime: number) => (lifetime <= 300 ? 30 : 60);

/**
 * The network says nothing about the session, so a lost connection is
 * retried until it's back; only repeated answers from the server without a
 * token end the session.
 */
export const persistently = <R>(
  ask: Effect.Effect<string | null, NoToken, R>
): Effect.Effect<string | null, never, R> =>
  Effect.suspend(() => {
    let refusals = 0;
    return ask.pipe(
      Effect.retry({
        schedule: onlineRetry,
        while: ({ reason }) =>
          reason === "offline" || ++refusals < REFUSALS_BEFORE_SIGN_OUT,
      }),
      Effect.orElseSucceed(() => null)
    );
  });

/**
 * Runs behind the signed-in app for one session, until its Scope closes.
 * `pageToken` is the token the server rendered the page with. A page the
 * browser kept has none: the server's own page, on its way, brings it
 * (`arrivingToken`).
 */
export const keepSession = Effect.fnUntraced(function* ({
  arrivingToken,
  pageToken,
  sessionId,
  userId,
}: {
  arrivingToken?: Effect.Effect<string | null>;
  pageToken: string | null;
  sessionId: string;
  userId: string;
}) {
  const registry = yield* AtomRegistry.AtomRegistry;
  const scope = yield* Effect.scope;
  const run = yield* FiberSet.makeRuntime<never>();
  const change = (changes: Partial<PageSession>) =>
    registry.update(sessionAtom, (session) => ({ ...session, ...changes }));
  const update = (changes: Partial<PageSession>) =>
    Effect.sync(() => change(changes));

  let token = pageToken;
  let arriving = arrivingToken;
  /** The token the app API was last given. */
  let handedOut: string | null = null;
  /** This device's clock minus WorkOS's (seconds), once a renewal shows it. */
  let clockOffset = 0;
  let renewing: Fiber.Fiber<string | null, NoToken> | undefined;
  let refusedByBackend = false;

  const now = Effect.map(Clock.currentTimeMillis, (millis) => millis / 1000);

  /** Seconds until the token should be renewed; undefined if it never says. */
  const secondsLeft = Effect.map(now, (seconds) => {
    const claims = token === null ? undefined : claimsOf(token);
    if (!claims) {
      return;
    }
    const issued = claims.iat ?? seconds - clockOffset;
    return claims.exp - marginOf(claims.exp - issued) - (seconds - clockOffset);
  });

  const renewOnce = Effect.gen(function* () {
    const askedAt = yield* now;
    const brought = arriving ? yield* arriving : null;
    arriving = undefined;
    const fresh = brought ?? (yield* askForToken);
    const { iat, sub } = (fresh === null ? null : claimsOf(fresh)) ?? {};
    if (iat !== undefined) {
      clockOffset = askedAt - iat;
    }
    if (sub !== undefined && sub !== userId) {
      // Another tab signed someone else in. This page is still the first
      // person's, so it never uses the token: the gate loads the page again.
      token = null;
      change({ sessionId: null, userId: sub });
      return null;
    }
    token = fresh;
    return fresh;
  }).pipe(
    Effect.tap(() => update({ failed: false })),
    Effect.tapError(() => update({ failed: true })),
    Effect.ensuring(
      Effect.sync(() => {
        renewing = undefined;
      })
    )
  );

  /** Everyone who asks during a renewal gets its answer. */
  const renew = Effect.suspend(() =>
    renewing
      ? Fiber.join(renewing)
      : Effect.forkIn(renewOnce, scope).pipe(
          Effect.tap((fiber) =>
            Effect.sync(() => {
              // Unless it already finished.
              renewing = fiber.pollUnsafe() ? undefined : fiber;
            })
          ),
          Effect.flatMap(Fiber.join)
        )
  );

  const current = Effect.flatMap(secondsLeft, (left) =>
    token !== null && (left === undefined || left > 0)
      ? Effect.succeed(token)
      : renew
  );

  // The backend refused `handedOut`; a renewal since then may have replaced
  // it already, and rotating the session again would be for nothing.
  const newer = Effect.flatMap(current, (held) =>
    held !== null && held !== handedOut ? Effect.succeed(held) : renew
  );

  // The server checked the page's token moments ago, so the first reads use
  // it even when this device's clock says it's over.
  const first = Effect.suspend(() =>
    handedOut === null && pageToken !== null && token === pageToken
      ? Effect.succeed(pageToken)
      : current
  );

  const source: TokenSource = ({ forceRefresh }) =>
    persistently(forceRefresh ? newer : first).pipe(
      Effect.tap((given) => {
        handedOut = given;
        if (given === null) {
          return update({ phase: "ended" });
        }
        return refusedByBackend ? Effect.void : update({ phase: "ready" });
      })
    );

  yield* update({ failed: false, phase: "checking", sessionId, userId });
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      setAppApiTokenSource(source);
      setAppApiSessionRejectedHandler(() => {
        refusedByBackend = true;
        change({ phase: "ended" });
      });
    }),
    () =>
      Effect.sync(() => {
        setAppApiTokenSource(null);
        setAppApiSessionRejectedHandler(() => undefined);
      })
  );
  yield* Effect.forkScoped(source({ forceRefresh: false }));

  const wake = () => {
    run(Effect.ignore(current));
  };
  yield* listen(document, "visibilitychange", () => {
    if (document.visibilityState === "visible") {
      wake();
    }
  });
  yield* Effect.forEach(
    ["focus", "online", "pageshow"],
    (event) => listen(window, event, wake),
    { discard: true }
  );

  // Asking after the wait, not before, means a token renewed meanwhile
  // (on focus, say) is found fresh and only moves the next wait.
  const waitSeconds = Effect.map(secondsLeft, (left) =>
    Math.max(left ?? RETRY_AFTER_SECONDS, MIN_DELAY_SECONDS)
  );
  yield* Effect.gen(function* () {
    let wait = yield* waitSeconds;
    while (true) {
      yield* Effect.sleep(wait * 1000);
      wait = yield* current.pipe(
        Effect.flatMap(() => waitSeconds),
        Effect.orElseSucceed(() => RETRY_AFTER_SECONDS)
      );
    }
  }).pipe(Effect.forkScoped);
});
