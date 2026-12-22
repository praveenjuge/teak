import { Effect, type Exit, Fiber } from "effect";
import type { AuthDiscovery } from "./authDiscovery";
import { type AuthDiscoveryError, authServer } from "./authServer";
import {
  type ConnectRequestError,
  connectOwnerId,
  connectTokens,
  disconnectGrant,
  pkceChallenge,
} from "./connectEffects";
import {
  ACCESS_TOKEN_REFRESH_MARGIN_MS,
  isBound,
  isRefreshTokenDead,
  matchesBinding,
  type OAuthCredentials,
  OAuthSessionError,
  type OAuthSessionOptions,
  type OAuthSignOutResult,
  sameUrl,
  signInFailed,
} from "./oauthCredentials";
import {
  type ForeignAnswer,
  foreign,
  type OAuthForeignFailure,
  OAuthInvalid,
} from "./oauthHttp";
import { createConnectAuthorizeUrl, randomBase64Url } from "./workosConnect";

// The OAuth session as Effects; oauthSession.ts holds its types and the
// Promise form, createOAuthSession.

/** What a session's Effects fail with besides its own `OAuthSessionError`. */
export type OAuthSessionFailure =
  | AuthDiscoveryError
  | ConnectRequestError
  | OAuthSessionError
  | OAuthInvalid;

/** Where an Effect client keeps its sign-in; `null` clears it. */
export interface OAuthCredentialEffectStore {
  read: () => ForeignAnswer<OAuthCredentials | null>;
  write: (credentials: OAuthCredentials | null) => ForeignAnswer<unknown>;
}

/** {@link OAuthSessionOptions}, whose store and lock may be Effects. */
export interface OAuthSessionEffectOptions
  extends Omit<OAuthSessionOptions, "store"> {
  store: OAuthCredentialEffectStore;
  /**
   * `lock` as an Effect: runs `work` while no other credential work runs.
   * Used instead of `lock` when both are given.
   */
  withLock?: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<A, unknown>;
}

/** {@link OAuthSignInInput}, whose callbacks may be Effects. */
export interface OAuthSignInEffectInput {
  authorize: (url: URL) => ForeignAnswer<string | URL | null>;
  cancelled?: () => ForeignAnswer<boolean>;
  redirectUri: string;
}

/**
 * One OAuth sign-in for a Teak client, as Effects: the saved sign-in's
 * credentials for a request (refreshed when they need it), sign-in and
 * sign-out. The client supplies where tokens are kept, a lock and the
 * browser hand-off; the lifecycle is the same everywhere.
 */
export const makeOAuthSession = (options: OAuthSessionEffectOptions) => {
  const { apiUrl, store, surface } = options;
  // Runs credential work one at a time under the client's lock. The work
  // runs to its end inside the lock, whoever stops waiting for it, and its
  // outcome is returned outside: a refresh cut short would lose the rotated
  // token.
  const underLock = <A, E>(
    work: Effect.Effect<A, E>
  ): Effect.Effect<Exit.Exit<A, E>, OAuthForeignFailure> => {
    const { lock, withLock } = options;
    if (withLock) {
      const finished = Effect.uninterruptible(
        Effect.flatMap(
          Effect.forkDetach(Effect.interruptible(work)),
          Fiber.await
        )
      );
      return foreign(() => withLock(finished));
    }
    return lock
      ? foreign(() => lock(() => Effect.runPromiseExit(work)))
      : Effect.exit(work);
  };
  const locked = <A, E>(
    work: Effect.Effect<A, E>
  ): Effect.Effect<A, E | OAuthForeignFailure> =>
    Effect.flatten(underLock(work));
  const read = foreign(() => store.read());
  const write = (credentials: OAuthCredentials | null) =>
    foreign(() => store.write(credentials)).pipe(Effect.asVoid);
  let signOutEpoch = 0;
  const local = true;

  const discover = (forceRefresh = false) =>
    authServer(options.authSiteUrl ?? apiUrl, {
      forceRefresh,
      ...(options.localIssuer ? { localIssuer: options.localIssuer } : {}),
    }).pipe(
      Effect.flatMap((auth) =>
        options.expectedIssuer && !sameUrl(options.expectedIssuer, auth.issuer)
          ? Effect.fail(new OAuthSessionError("unexpected_issuer"))
          : Effect.succeed(auth)
      )
    );
  const rediscover = discover(true).pipe(Effect.ignore);
  const rediscoverOnFailure = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.tapError(effect, () => rediscover);

  const clientId = (auth: AuthDiscovery) => auth.clients[surface];
  const matches = (credentials: OAuthCredentials, auth: AuthDiscovery) =>
    matchesBinding(credentials, {
      origin: apiUrl,
      issuer: auth.issuer,
      clientId: clientId(auth),
    });
  const boundHere = (credentials: OAuthCredentials) =>
    isBound(credentials) &&
    credentials.origin === apiUrl &&
    (!options.expectedIssuer ||
      sameUrl(options.expectedIssuer, credentials.issuer ?? ""));
  const fresh = (credentials: OAuthCredentials) =>
    credentials.expiresAt - Date.now() >= ACCESS_TOKEN_REFRESH_MARGIN_MS;

  /** Tokens for a grant, or null when the refresh token is dead. */
  const grant = (auth: AuthDiscovery, body: Record<string, string>) =>
    connectTokens(auth, {
      clientId: clientId(auth),
      grant: body,
      local,
    }).pipe(
      Effect.flatMap((result) => {
        if (result.ok) {
          const { accessToken, expiresAt, refreshToken } = result.tokens;
          return Effect.succeed<OAuthCredentials | null>({
            accessToken,
            expiresAt,
            refreshToken,
            origin: apiUrl,
            issuer: auth.issuer,
            clientId: clientId(auth),
          });
        }
        return isRefreshTokenDead(result)
          ? Effect.succeed(null)
          : Effect.fail(signInFailed(result.status));
      })
    );

  const refresh = (credentials: OAuthCredentials, auth: AuthDiscovery) =>
    Effect.gen(function* () {
      const renewed = yield* rediscoverOnFailure(
        grant(auth, {
          grant_type: "refresh_token",
          refresh_token: credentials.refreshToken,
        })
      );
      if (!renewed) {
        yield* write(null);
        yield* rediscover;
        return null;
      }
      const saved = { ...renewed, ownerId: credentials.ownerId };
      yield* write(saved);
      return saved;
    });

  // The access tokens this session handed out, with the refresh token each
  // came with: a 401 for one is a reason to refresh only while the saved
  // tokens are still those.
  const issued = new Map<string, string>();
  const hand = (credentials: OAuthCredentials) => {
    issued.set(credentials.accessToken, credentials.refreshToken);
    if (issued.size > 2) {
      issued.delete(issued.keys().next().value as string);
    }
    return credentials;
  };

  const revoke = (
    credentials: OAuthCredentials,
    refreshSaved: boolean
  ): Effect.Effect<
    OAuthSignOutResult,
    OAuthSessionFailure | OAuthForeignFailure
  > =>
    Effect.gen(function* () {
      if (!isBound(credentials)) {
        return "disconnected" as const;
      }
      if (credentials.origin !== apiUrl) {
        return yield* new OAuthInvalid({
          message: "The saved sign-in belongs to another deployment.",
        });
      }
      let refreshDied = false;
      const result = yield* disconnectGrant(apiUrl, credentials.accessToken, {
        local,
        refreshAccessToken:
          refreshSaved && credentials.refreshToken
            ? Effect.gen(function* () {
                const auth = yield* discover(true);
                if (!matches(credentials, auth)) {
                  return yield* new OAuthInvalid({
                    message:
                      "The saved sign-in belongs to another sign-in server.",
                  });
                }
                const renewed = yield* refresh(credentials, auth);
                refreshDied = renewed === null;
                return renewed?.accessToken ?? null;
              })
            : undefined,
      });
      if (result === "disconnected") {
        return "disconnected" as const;
      }
      if (result === "refresh_rejected" || refreshDied) {
        return "signed-out-here" as const;
      }
      return yield* new OAuthInvalid({
        message: "Teak did not confirm the disconnect.",
      });
    });

  /**
   * The saved sign-in's credentials for a request: fresh ones as they are,
   * expired (or, after a 401, rejected) ones refreshed. Null when there is
   * no usable sign-in.
   */
  const credentialsFor = (rejectedToken?: string) =>
    locked(
      Effect.gen(function* () {
        const startedAt = signOutEpoch;
        const signedOut = () => startedAt !== signOutEpoch;
        const current = yield* read;
        if (!current) {
          return null;
        }
        const force = rejectedToken !== undefined;
        if (fresh(current) && !force && boundHere(current)) {
          return signedOut() ? null : hand(current);
        }
        const auth = yield* discover(force);
        if (!matches(current, auth)) {
          return null;
        }
        const replaced =
          force &&
          (current.accessToken !== rejectedToken ||
            current.refreshToken !== issued.get(rejectedToken));
        if (fresh(current) && (!force || replaced)) {
          return signedOut() ? null : hand(current);
        }
        if (!current.refreshToken) {
          return null;
        }
        const renewed = yield* refresh(current, auth);
        if (!renewed) {
          return null;
        }
        const latest = yield* discover();
        if (signedOut()) {
          // Sign-out ran while this refresh did: the rotated grant is still
          // live, so it is disconnected too, and never reaches the API.
          if (matches(renewed, latest)) {
            yield* Effect.ignore(revoke(renewed, false));
          }
          yield* write(null);
          return null;
        }
        return matches(renewed, latest) ? hand(renewed) : null;
      })
    );

  // Concurrent reads share one resolution; a 401 waits for it and asks again.
  // Each resolution runs on its own, so a caller that gives up doesn't stop
  // a refresh the others are waiting on, or lose its rotated token.
  let pending:
    | Fiber.Fiber<
        OAuthCredentials | null,
        OAuthSessionFailure | OAuthForeignFailure
      >
    | undefined;
  const credentials = (
    rejectedToken?: string
  ): Effect.Effect<
    OAuthCredentials | null,
    OAuthSessionFailure | OAuthForeignFailure
  > =>
    Effect.suspend(() => {
      if (pending) {
        return rejectedToken === undefined
          ? Fiber.join(pending)
          : Fiber.await(pending).pipe(
              Effect.flatMap(() => credentials(rejectedToken))
            );
      }
      const work = Effect.runFork(credentialsFor(rejectedToken));
      pending = work;
      work.addObserver(() => {
        if (pending === work) {
          pending = undefined;
        }
      });
      return Fiber.join(work);
    });

  /**
   * The saved sign-in's access token, or null without one. With
   * `ownerId`, a sign-in for another account is refused instead of used.
   */
  const accessToken = (
    providerOptions: { ownerId?: string; rejectedToken?: string } = {}
  ) =>
    credentials(providerOptions.rejectedToken).pipe(
      Effect.flatMap((current) =>
        current &&
        providerOptions.ownerId &&
        current.ownerId !== providerOptions.ownerId
          ? Effect.fail(new OAuthSessionError("account_changed"))
          : Effect.succeed(current?.accessToken ?? null)
      )
    );

  /**
   * Signs in through the browser. `authorize` opens the URL and returns the
   * redirect it ends on, at `redirectUri`. A sign-in for another account
   * disconnects the one it replaces.
   */
  const signIn = (input: OAuthSignInEffectInput) =>
    Effect.suspend(() => {
      const startedAt = signOutEpoch;
      return Effect.gen(function* () {
        const auth = yield* discover(true);
        const verifier = randomBase64Url(32);
        const state = randomBase64Url(32);
        const url = createConnectAuthorizeUrl(auth, {
          clientId: clientId(auth),
          codeChallenge: yield* pkceChallenge(verifier),
          redirectUri: input.redirectUri,
          state,
        });
        const callback = yield* foreign(() => input.authorize(url));
        if (!callback) {
          return yield* Effect.fail(new OAuthSessionError("cancelled"));
        }
        const result = yield* Effect.try({
          try: () => new URL(String(callback)),
          catch: () => new OAuthSessionError("not_verified"),
        });
        const expected = new URL(input.redirectUri);
        const code = result.searchParams.get("code");
        if (
          result.origin !== expected.origin ||
          result.pathname !== expected.pathname ||
          result.searchParams.get("state") !== state ||
          !code ||
          result.searchParams.has("error")
        ) {
          return yield* Effect.fail(new OAuthSessionError("not_verified"));
        }
        // A registration that changed while the browser was open must not
        // receive the code meant for the old one.
        if (startedAt !== signOutEpoch) {
          return yield* Effect.fail(new OAuthSessionError("signed_out"));
        }
        const current = yield* discover(true);
        if (
          current.issuer !== auth.issuer ||
          clientId(current) !== clientId(auth)
        ) {
          return yield* Effect.fail(new OAuthSessionError("provider_changed"));
        }
        const credentials = yield* grant(current, {
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: input.redirectUri,
        });
        if (!credentials) {
          return yield* Effect.fail(signInFailed());
        }
        const ownerId = yield* connectOwnerId(apiUrl, credentials.accessToken, {
          local,
        });
        if (!ownerId) {
          return yield* Effect.fail(
            new OAuthSessionError("account_unverified")
          );
        }
        const signedIn = { ...credentials, ownerId };
        yield* locked(
          Effect.gen(function* () {
            const cancelled = input.cancelled;
            if (
              startedAt !== signOutEpoch ||
              (cancelled && (yield* foreign(cancelled)))
            ) {
              return yield* Effect.fail(new OAuthSessionError("signed_out"));
            }
            const latest = yield* discover(true);
            if (!matches(signedIn, latest)) {
              return yield* Effect.fail(
                new OAuthSessionError("provider_changed")
              );
            }
            const previous = yield* read;
            const sameOwner =
              previous &&
              matches(previous, latest) &&
              previous.ownerId === signedIn.ownerId;
            if (previous && !sameOwner) {
              const kept = yield* revoke(previous, true).pipe(
                Effect.as(false),
                // One from a registration the deployment no longer lists
                // can't be refreshed to disconnect it; it gives way to the
                // new one.
                Effect.catch(() => Effect.succeed(matches(previous, latest)))
              );
              if (kept) {
                return yield* Effect.fail(
                  new OAuthSessionError("previous_kept")
                );
              }
            }
            yield* write(signedIn);
          })
        );
        return signedIn;
      }).pipe(rediscoverOnFailure);
    });

  /**
   * Disconnects this sign-in from Teak and clears it. `signed-out-here`
   * means Teak couldn't be told (the grant was already dead), so other
   * installations stay connected until disconnected in Settings. Fails,
   * keeping the sign-in, when Teak can't be reached.
   */
  const signOut = Effect.suspend(() => {
    signOutEpoch += 1;
    return locked(
      Effect.gen(function* () {
        const saved = yield* read;
        const result = saved
          ? yield* revoke(saved, true)
          : ("disconnected" as const);
        yield* write(null);
        return result;
      })
    );
  });

  return { accessToken, credentials, discover, signIn, signOut };
};

export type OAuthSessionEffects = ReturnType<typeof makeOAuthSession>;
