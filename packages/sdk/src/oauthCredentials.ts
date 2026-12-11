import { Effect } from "effect";
import type { OAuthSurface } from "./authDiscovery";
import { TeakApiError, type TeakApiErrorCode } from "./errors";
import { foreign, runOAuth } from "./oauthHttp";
import type { ConnectTokenResult } from "./workosConnect";

/** The deployment, issuer and OAuth client a sign-in was issued for. */
export interface CredentialBinding {
  clientId: string;
  issuer: string;
  origin: string;
}

export const isBound = (
  saved: Partial<CredentialBinding> | undefined
): saved is CredentialBinding =>
  Boolean(saved?.origin && saved.issuer && saved.clientId);

/**
 * Whether a saved sign-in was issued for this deployment, issuer and client.
 * @deprecated `createOAuthSession` checks this; it stays for older callers.
 */
export const matchesBinding = (
  saved: Partial<CredentialBinding> | undefined,
  current: CredentialBinding
): boolean =>
  saved?.origin === current.origin &&
  saved.issuer === current.issuer &&
  saved.clientId === current.clientId;

/**
 * Whether a token response proved the refresh token dead.
 * @deprecated `createOAuthSession` handles a dead refresh token.
 */
export const isRefreshTokenDead = (result: ConnectTokenResult): boolean =>
  !result.ok && result.reason === "refresh_token_rejected";

/**
 * Runs a refresh and saves what it returns before anything else: a refresh
 * rotates the refresh token, so losing the replacement signs the user out.
 * @deprecated `createOAuthSession` saves every rotation itself.
 */
export const refreshAndSave = <T>(
  refresh: () => Promise<T>,
  save: (renewed: NonNullable<T>) => unknown
): Promise<T> =>
  runOAuth(
    Effect.tap(foreign(refresh), (renewed) =>
      renewed === null || renewed === undefined
        ? Effect.void
        : foreign(() => save(renewed as NonNullable<T>))
    )
  );

/**
 * A saved access token is used until it has this long left; then it is
 * refreshed first, so it can't expire on the way to Teak.
 */
export const ACCESS_TOKEN_REFRESH_MARGIN_MS = 60_000;

/** A sign-in's tokens and what they were issued for. */
export interface OAuthCredentials {
  accessToken: string;
  /** The OAuth client the tokens were issued to. */
  clientId?: string;
  /** When the access token expires, in epoch milliseconds. */
  expiresAt: number;
  issuer?: string;
  /** The Teak deployment the tokens were issued for (the session's `apiUrl`). */
  origin?: string;
  /** The Teak account the sign-in verified. */
  ownerId?: string;
  refreshToken: string;
}

/** Where a client keeps its sign-in; `null` clears it. */
export interface OAuthCredentialStore {
  read: () => OAuthCredentials | null | Promise<OAuthCredentials | null>;
  write: (credentials: OAuthCredentials | null) => unknown;
}

export interface OAuthSessionOptions {
  /** The Teak API the tokens are for, and the credential's binding. */
  apiUrl: string;
  /** Where to read the OAuth discovery document; defaults to `apiUrl`. */
  authSiteUrl?: string;
  /**
   * The issuer this client was told to use (such as `TEAK_AUTH_URL`);
   * a deployment naming another one is refused.
   */
  expectedIssuer?: string;
  /** A loopback issuer a local development stack may name. */
  localIssuer?: string;
  /**
   * Runs credential work one at a time. A client whose processes share the
   * store passes a lock that holds across them; a refresh rotates the
   * refresh token, so two at once would sign the loser out.
   */
  lock?: <T>(work: () => Promise<T>) => Promise<T>;
  store: OAuthCredentialStore;
  surface: OAuthSurface;
}

/** The browser hand-off of a sign-in: open `url`, return the redirect it ends on. */
export type OAuthAuthorize = (url: URL) => Promise<string | URL | null>;

export type OAuthSignOutResult = "disconnected" | "signed-out-here";

const trimSlashes = (value: string) => {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") {
    end -= 1;
  }
  return value.slice(0, end);
};

export const sameUrl = (a: string, b: string) =>
  trimSlashes(a) === trimSlashes(b);

/**
 * Why a sign-in step stopped, for each client to say in its own words:
 * - `cancelled`: the browser hand-off ended without a sign-in.
 * - `not_verified`: the redirect didn't match the request (state or code).
 * - `provider_changed`: the client registration changed during sign-in.
 * - `signed_out`: sign-out ran while the sign-in was finishing.
 * - `previous_kept`: the sign-in it replaces couldn't be disconnected.
 * - `account_unverified`: Teak didn't confirm the signed-in account.
 * - `account_changed`: the saved sign-in is for another account.
 * - `token_rejected`: the sign-in server refused or failed a token request.
 * - `unexpected_issuer`: the deployment names another sign-in server than
 *   the one the client was told to use.
 */
export type OAuthFailure =
  | "account_changed"
  | "account_unverified"
  | "cancelled"
  | "not_verified"
  | "previous_kept"
  | "provider_changed"
  | "signed_out"
  | "token_rejected"
  | "unexpected_issuer";

const MESSAGES: Record<OAuthFailure, string> = {
  account_changed:
    "The signed-in account changed. Sign in to the original account to finish.",
  account_unverified: "Could not verify your account. Sign in again.",
  cancelled: "Sign-in was canceled.",
  not_verified: "Sign-in could not be verified. Sign in again.",
  previous_kept:
    "Your earlier sign-in is still saved. Sign out before signing in again.",
  provider_changed: "The sign-in server changed during sign-in. Sign in again.",
  signed_out: "Sign-in was cancelled by signing out. Sign in again.",
  token_rejected: "Could not complete Teak sign-in.",
  unexpected_issuer:
    "The deployment names another sign-in server than the one this client was told to use.",
};

// Sign in again (auth), the state moved underneath (conflict), another
// account (forbidden), or the client is pointed at the wrong server (config).
const CODES: Record<OAuthFailure, TeakApiErrorCode> = {
  account_changed: "FORBIDDEN",
  account_unverified: "UNAUTHORIZED",
  cancelled: "AUTH_REQUIRED",
  not_verified: "UNAUTHORIZED",
  previous_kept: "CONFLICT",
  provider_changed: "CONFLICT",
  signed_out: "CONFLICT",
  token_rejected: "UNAUTHORIZED",
  unexpected_issuer: "CONFIG_ERROR",
};

/** A sign-in or token step that stopped; `reason` says which. */
export class OAuthSessionError extends TeakApiError {
  reason: OAuthFailure;

  constructor(reason: OAuthFailure, init?: { status?: number }) {
    super(CODES[reason], MESSAGES[reason], init);
    this.name = "OAuthSessionError";
    this.reason = reason;
  }
}

export const signInFailed = (status?: number) =>
  new OAuthSessionError("token_rejected", { status });

/** The browser hand-off and save check of one sign-in. */
export interface OAuthSignInInput {
  authorize: OAuthAuthorize;
  /**
   * Called under the lock just before the new sign-in is saved; true
   * means sign-out ran meanwhile (in this or another process) and the
   * new grant is dropped.
   */
  cancelled?: () => boolean | Promise<boolean>;
  redirectUri: string;
}
