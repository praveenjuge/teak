import { resolveTeakDevAppUrl } from "@teak/shared/devUrls";
import { Cause, Clock, Data, Deferred, Effect } from "effect";
import {
  createOAuthSession,
  type OAuthCredentials,
  type OAuthFailure,
  type OAuthSession,
  OAuthSessionError,
  TeakApiError,
} from "teak-sdk";
import { makeTeakClient, type TeakEffectClient } from "teak-sdk/effect";
import { type Browser, browser } from "wxt/browser";
import { type BrowserApiFailed, browserCall, readStored } from "./browserCall";
import { captureOwnerKey, siteStorageKey, teakSite } from "./captureOwner";
import { rememberAccountLocale } from "./locale";
import { isPrivateSession } from "./privateSession";
import { recordApiRequest } from "./requestBudget";
import { captureExtensionEvent } from "./telemetry";

const IS_FIREFOX = import.meta.env.BROWSER === "firefox";
const SURFACE = IS_FIREFOX ? "firefox" : "chrome";
const tokenKey = () => siteStorageKey("teakOAuthCredentials");

export const UNREACHABLE_MESSAGE =
  "Couldn't reach Teak. Check your connection and try again.";

/** What went wrong signing in, in the extension's words. */
const SIGN_IN_WORDS: Record<OAuthFailure, string> = {
  account_changed:
    "Your account changed. Sign in to the original account to finish this save.",
  account_unverified: "Could not verify your account. Please sign in again.",
  cancelled: "Sign-in was canceled.",
  not_verified: "Sign-in could not be verified.",
  previous_kept:
    "Could not sign out of your earlier account. Please try again.",
  provider_changed: "Sign-in provider changed. Please try again.",
  signed_out: "Sign-in was canceled because you signed out.",
  token_rejected: "Could not connect to Teak. Please try again.",
  unexpected_issuer: "Sign-in provider changed. Please try again.",
};

/** Signing in, out, or reading the account failed; `message` says why. */
export class AuthFailed extends Data.TaggedError("AuthFailed")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/**
 * A failure from the SDK in the extension's words: each browser words a
 * network failure differently ("Failed to fetch", "NetworkError when
 * attempting to fetch resource."), and the SDK says it once.
 */
export const inExtensionWords = (error: unknown): unknown => {
  if (error instanceof OAuthSessionError) {
    return new AuthFailed({
      message: SIGN_IN_WORDS[error.reason],
      cause: error,
    });
  }
  if (
    (error instanceof TeakApiError && error.kind === "network") ||
    error instanceof TypeError
  ) {
    return new AuthFailed({ message: UNREACHABLE_MESSAGE, cause: error });
  }
  return error;
};

/** `inExtensionWords`, as the failure of an Effect. */
const asAuthFailed = (error: unknown): AuthFailed => {
  const worded = inExtensionWords(error);
  if (worded instanceof AuthFailed) {
    return worded;
  }
  return new AuthFailed({
    message: worded instanceof Error ? worded.message : String(worded),
    cause: error,
  });
};

export const AUTH_STATE_KEY = "teakOAuthState";
interface Credentials {
  accessToken: string;
  clientId?: string;
  expiresAt: number;
  issuer?: string;
  refreshToken: string;
  siteUrl?: string;
  userId?: string;
}
let ready: Effect.Effect<void> | undefined;
let login: Deferred.Deferred<void, AuthFailed> | undefined;

// Firefox and older Chromium builds can't restrict storage.local to trusted
// extension contexts (Chromium's setAccessLevel is missing there, and calling
// it threw before the background could start).
const canProtectLocalStorage = () =>
  !IS_FIREFOX && typeof browser.storage.local.setAccessLevel === "function";

/** Protects stored sign-ins from content scripts; runs once per wake. */
export const initializeAuth: Effect.Effect<void> = Effect.suspend(() => {
  ready ??= Effect.runSync(
    Effect.cached(
      canProtectLocalStorage()
        ? protectLocalStorage.pipe(Effect.ignore({ log: "Warn" }))
        : Effect.void
    )
  );
  return ready;
});

const protectLocalStorage = Effect.gen(function* () {
  yield* browserCall("storage.setAccessLevel", () =>
    browser.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
  );
  // The sign-in stays where it was; failing here must not block sign-in.
  yield* moveDatabaseCredentials.pipe(Effect.ignore);
});

const CREDENTIAL_DATABASE = "teak-oauth";

// A sign-in kept in IndexedDB while the browser lacked setAccessLevel moves to
// the protected storage.local once a browser update adds it, so the update
// doesn't sign anyone out. Browsers that never needed the database skip it.
const moveDatabaseCredentials = Effect.gen(function* () {
  const databases = yield* browserCall("indexedDB.databases", () =>
    globalThis.indexedDB?.databases?.()
  );
  if (!databases?.some(({ name }) => name === CREDENTIAL_DATABASE)) {
    return;
  }
  const saved = yield* databaseCredentials.read;
  if (saved === undefined) {
    return;
  }
  if ((yield* readStored(browser.storage.local, tokenKey())) === undefined) {
    yield* browserCall("storage.set", () =>
      browser.storage.local.set({ [tokenKey()]: saved })
    );
  }
  yield* databaseCredentials.clear;
});

/** The sign-in database could not be opened, read or written. */
class CredentialDatabaseFailed extends Data.TaggedError(
  "CredentialDatabaseFailed"
)<{ readonly cause: unknown }> {}

const openCredentialDatabase = Effect.acquireRelease(
  Effect.callback<IDBDatabase, CredentialDatabaseFailed>((resume) => {
    const request = indexedDB.open(CREDENTIAL_DATABASE, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("credentials");
    request.onsuccess = () => resume(Effect.succeed(request.result));
    request.onerror = () =>
      resume(
        Effect.fail(new CredentialDatabaseFailed({ cause: request.error }))
      );
  }),
  (database) => Effect.sync(() => database.close())
);

// Where storage.local can't be protected, the extension-origin IndexedDB holds
// the sign-in: content scripts can't read it, and it survives background-page
// restarts. Chromium with setAccessLevel keeps its existing protected storage.
const withCredentialDatabase = <T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>
): Effect.Effect<T, CredentialDatabaseFailed> =>
  Effect.scoped(
    Effect.flatMap(openCredentialDatabase, (database) =>
      Effect.callback<T, CredentialDatabaseFailed>((resume) => {
        const transaction = database.transaction("credentials", mode);
        const request = operation(transaction.objectStore("credentials"));
        transaction.oncomplete = () => resume(Effect.succeed(request.result));
        transaction.onerror = () =>
          resume(
            Effect.fail(
              new CredentialDatabaseFailed({ cause: transaction.error })
            )
          );
        transaction.onabort = () =>
          resume(
            Effect.fail(
              new CredentialDatabaseFailed({
                cause:
                  transaction.error ?? new Error("Could not store sign-in."),
              })
            )
          );
      })
    )
  );

type StoreFailure = BrowserApiFailed | CredentialDatabaseFailed;

interface CredentialStore {
  clear: Effect.Effect<void, StoreFailure>;
  read: Effect.Effect<unknown, StoreFailure>;
  write: (
    credentials: Credentials,
    localFields: Record<string, unknown>
  ) => Effect.Effect<void, StoreFailure>;
}

const databaseCredentials: CredentialStore = {
  read: Effect.suspend(() =>
    withCredentialDatabase("readonly", (store) => store.get(tokenKey()))
  ),
  write: (credentials, localFields) =>
    Effect.andThen(
      withCredentialDatabase("readwrite", (store) =>
        store.put(credentials, tokenKey())
      ),
      browserCall("storage.set", () => browser.storage.local.set(localFields))
    ),
  clear: Effect.suspend(() =>
    withCredentialDatabase("readwrite", (store) => store.delete(tokenKey()))
  ).pipe(Effect.asVoid),
};

const storageAreaCredentials = (
  area: Browser.storage.StorageArea
): CredentialStore => ({
  read: Effect.suspend(() => readStored(area, tokenKey())),
  write: (credentials, localFields) =>
    area === browser.storage.local
      ? browserCall("storage.set", () =>
          area.set({ ...localFields, [tokenKey()]: credentials })
        )
      : Effect.andThen(
          browserCall("storage.set", () =>
            area.set({ [tokenKey()]: credentials })
          ),
          browserCall("storage.set", () =>
            browser.storage.local.set(localFields)
          )
        ),
  clear: Effect.suspend(() =>
    browserCall("storage.remove", () => area.remove(tokenKey()))
  ),
});

const credentialStore = (): CredentialStore => {
  if (canProtectLocalStorage()) {
    return storageAreaCredentials(browser.storage.local);
  }
  // A private session can't open IndexedDB; its session storage, which the
  // browser never shows content scripts, holds the sign-in until it closes.
  return isPrivateSession()
    ? storageAreaCredentials(browser.storage.session)
    : databaseCredentials;
};

const readCredentials = Effect.gen(function* () {
  yield* initializeAuth;
  const record = (yield* credentialStore().read) as
    | Partial<Credentials>
    | undefined;
  return record &&
    typeof record.accessToken === "string" &&
    record.accessToken.length > 0 &&
    typeof record.refreshToken === "string" &&
    record.refreshToken.length > 0 &&
    Number.isSafeInteger(record.expiresAt)
    ? (record as Credentials)
    : null;
});

const writeCredentials = (credentials: Credentials | null) =>
  Effect.gen(function* () {
    if (credentials) {
      yield* credentialStore().write(
        credentials,
        credentials.userId ? { [captureOwnerKey()]: credentials.userId } : {}
      );
    } else {
      yield* credentialStore().clear;
    }
    const changedAt = yield* Clock.currentTimeMillis;
    yield* browserCall("storage.set", () =>
      browser.storage.local.set({
        [AUTH_STATE_KEY]: {
          authenticated: Boolean(credentials),
          pending: false,
          changedAt,
        },
      })
    );
  });

// The saved shape stays as it was, so an update signs nobody out.
const fromSaved = (saved: Credentials | null): OAuthCredentials | null =>
  saved && {
    accessToken: saved.accessToken,
    expiresAt: saved.expiresAt,
    refreshToken: saved.refreshToken,
    ...(saved.siteUrl ? { origin: saved.siteUrl } : {}),
    ...(saved.issuer ? { issuer: saved.issuer } : {}),
    ...(saved.clientId ? { clientId: saved.clientId } : {}),
    ...(saved.userId ? { ownerId: saved.userId } : {}),
  };
const toSaved = (credentials: OAuthCredentials): Credentials => ({
  accessToken: credentials.accessToken,
  expiresAt: credentials.expiresAt,
  refreshToken: credentials.refreshToken,
  ...(credentials.origin ? { siteUrl: credentials.origin } : {}),
  ...(credentials.issuer ? { issuer: credentials.issuer } : {}),
  ...(credentials.clientId ? { clientId: credentials.clientId } : {}),
  ...(credentials.ownerId ? { userId: credentials.ownerId } : {}),
});

let session: OAuthSession | undefined;
/** The extension's sign-in: kept in protected storage, one change at a time. */
const oauthSession = (): OAuthSession => {
  session ??= createOAuthSession({
    apiUrl: teakSite(),
    authSiteUrl: import.meta.env.DEV ? teakSite() : "https://teakvault.com",
    surface: SURFACE,
    ...(import.meta.env.DEV
      ? { localIssuer: resolveTeakDevAppUrl(import.meta.env) }
      : {}),
    lock: (work) => navigator.locks.request("teak-oauth-credentials", work),
    // The SDK's session keeps its store as Promises.
    store: {
      read: () => Effect.runPromise(Effect.map(readCredentials, fromSaved)),
      write: (credentials) =>
        Effect.runPromise(
          writeCredentials(credentials && toSaved(credentials))
        ),
    },
  });
  return session;
};

// Counts Teak API requests for the saved-page badge's budget, and keeps
// cookies and redirects out of them.
const teakFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const base = teakSite();
  if (url.href === base || url.href.startsWith(`${base}/`)) {
    recordApiRequest();
  }
  // biome-ignore lint/plugin/no-promise-code: the SDK's transport takes a fetch function; this one only adds options to it.
  return fetch(input, { ...init, credentials: "omit", redirect: "error" });
}) as typeof fetch;

/**
 * The Teak API as the signed-in user, as Effects. A 401 refreshes the
 * sign-in; only a refresh Teak refuses signs out. With `ownerId`, a sign-in
 * for another account is refused instead of used.
 */
export const teakEffectClient = (
  options: { ownerId?: string; retries?: number } = {}
): TeakEffectClient =>
  makeTeakClient({
    baseUrl: teakSite(),
    fetch: teakFetch,
    ...(options.retries === undefined ? {} : { retries: options.retries }),
    tokenProvider: oauthSession().tokenProvider({
      ownerId: options.ownerId,
    }),
    userAgent: "teak-extension",
  });

/**
 * The signed-in user's access token, refreshed when it's about to expire, or
 * null with no usable sign-in. For the live socket, which can't send headers.
 */
export const currentAccessToken: Effect.Effect<string | null> = browserCall(
  "oauth.getAccessToken",
  () => oauthSession().tokenProvider({}).getAccessToken()
).pipe(
  Effect.map((token) => token || null),
  Effect.orElseSucceed(() => null)
);

/** Whether a failure means there is no usable sign-in. */
export const isSignedOut = (error: unknown) =>
  error instanceof TeakApiError &&
  error.kind === "auth" &&
  !(error instanceof OAuthSessionError);

const setAuthState = (state: Record<string, unknown>) =>
  browserCall("storage.set", () =>
    browser.storage.local.set({ [AUTH_STATE_KEY]: state })
  );

const signIn = Effect.gen(function* () {
  yield* initializeAuth;
  yield* setAuthState({ pending: true });
  const session = oauthSession();
  yield* Effect.tryPromise({
    try: () =>
      session.signIn({
        redirectUri: browser.identity.getRedirectURL("oauth/callback"),
        authorize: (url) =>
          Effect.runPromise(
            browserCall("identity.launchWebAuthFlow", () =>
              browser.identity.launchWebAuthFlow({
                url: url.toString(),
                interactive: true,
              })
            ).pipe(Effect.map((answer) => answer ?? null))
          ),
      }),
    catch: asAuthFailed,
  });
  yield* captureExtensionEvent("signed_in", {});
}).pipe(
  Effect.mapError(asAuthFailed),
  Effect.ensuring(
    Effect.gen(function* () {
      login = undefined;
      const changedAt = yield* Clock.currentTimeMillis;
      yield* setAuthState({ pending: false, changedAt }).pipe(Effect.ignore);
    })
  ),
  Effect.withSpan("auth.signIn")
);

/** Signs in through the browser's sign-in window; one sign-in at a time. */
export const beginOAuthSignIn: Effect.Effect<void, AuthFailed> = Effect.suspend(
  () => {
    if (login) {
      return Deferred.await(login);
    }
    const running = Deferred.makeUnsafe<void, AuthFailed>();
    login = running;
    return Effect.andThen(
      Effect.forkDetach(
        Effect.exit(signIn).pipe(
          Effect.flatMap((exit) => Deferred.done(running, exit))
        )
      ),
      Deferred.await(running)
    );
  }
);

export interface OAuthState {
  authenticated: boolean;
  notice?: string;
  pending: boolean;
  user?: { email: string; id: string; name?: string };
}

const signedOutState = Effect.gen(function* () {
  const state = yield* readStored(browser.storage.local, AUTH_STATE_KEY);
  const notice =
    typeof state === "object" &&
    state !== null &&
    "notice" in state &&
    typeof state.notice === "string"
      ? state.notice
      : undefined;
  return {
    authenticated: false,
    pending: Boolean(login),
    ...(notice ? { notice } : {}),
  } satisfies OAuthState;
});

/** Whether someone is signed in, and who. */
export const getOAuthState: Effect.Effect<OAuthState, AuthFailed> = Effect.gen(
  function* () {
    const user = yield* teakEffectClient().me();
    yield* rememberAccountLocale(user.locale).pipe(Effect.ignore);
    return {
      authenticated: true,
      pending: Boolean(login),
      user: {
        id: user.id,
        email: typeof user.email === "string" ? user.email : "",
        name: typeof user.name === "string" ? user.name : undefined,
      },
    } satisfies OAuthState;
  }
).pipe(
  // The SDK's Effect client lets a refused token refresh through as a
  // defect, so the whole cause is read.
  Effect.catchCause((cause) => {
    const error = Cause.squash(cause);
    const failure = inExtensionWords(error);
    const unreadable = (cause: unknown) =>
      new AuthFailed({ message: "Could not load your account.", cause });
    if (isSignedOut(error)) {
      return signedOutState.pipe(Effect.mapError(unreadable));
    }
    return Effect.fail(
      failure instanceof AuthFailed ? failure : unreadable(error)
    );
  }),
  Effect.withSpan("auth.state")
);

const SIGNED_OUT_HERE =
  "Signed out on this device. To disconnect other installations, use Settings → Security → Connected apps.";

/** Signs out here; answers a notice when other installations stay signed in. */
export const signOutOAuth: Effect.Effect<string | undefined, AuthFailed> =
  Effect.gen(function* () {
    yield* initializeAuth;
    const result = yield* Effect.tryPromise({
      try: () => oauthSession().signOut(),
      catch: (cause) =>
        new AuthFailed({
          message: "Could not sign out. Please try again.",
          cause,
        }),
    });
    yield* browserCall("storage.remove", () =>
      browser.storage.local.remove(captureOwnerKey())
    ).pipe(Effect.ignore);
    if (result === "signed-out-here") {
      const changedAt = yield* Clock.currentTimeMillis;
      yield* setAuthState({
        pending: false,
        changedAt,
        notice: SIGNED_OUT_HERE,
      }).pipe(Effect.ignore);
      return SIGNED_OUT_HERE;
    }
  }).pipe(Effect.withSpan("auth.signOut"));
