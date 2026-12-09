import { LocalStorage, OAuth } from "@raycast/api";
import {
  createOAuthSession,
  type OAuthCredentials,
  type OAuthSession,
  type OAuthSignOutResult,
  TeakApiError,
  type TokenProvider,
} from "teak-sdk";
import { RaycastApiError } from "./apiErrors";
import { getApiBaseUrl } from "./constants";

/**
 * Raycast's sign-in is teak-sdk's OAuth session: the SDK refreshes, rotates
 * and disconnects, and Raycast keeps the credentials in its encrypted
 * LocalStorage and opens the browser through its own PKCE client.
 */

const browser = new OAuth.PKCEClient({
  redirectMethod: OAuth.RedirectMethod.Web,
  providerName: "Teak",
  providerIcon: "icon.png",
  description: "Connect your Teak account to save and search cards.",
});

const credentialsKey = () => `teak.oauth.credentials:${getApiBaseUrl()}`;

// Raycast 1.0 kept tokens in a PKCE client per sign-in server, listed under
// this prefix. They move to the SDK's shape on first read, so an update
// doesn't sign anyone out.
const legacyPrefix = () =>
  `teak.oauth.provider:${encodeURIComponent(`${getApiBaseUrl()}/v1`)}:`;

interface LegacyConnection {
  clientId: string;
  issuer: string;
  providerId: string;
}

const parseLegacy = (value: unknown): LegacyConnection | null => {
  try {
    const raw = JSON.parse(String(value)) as Record<string, unknown>;
    const { clientId, issuer, providerId } = raw;
    return typeof clientId === "string" &&
      typeof issuer === "string" &&
      typeof providerId === "string" &&
      providerId.startsWith("teak:")
      ? { clientId, issuer, providerId }
      : null;
  } catch {
    return null;
  }
};

const legacyClient = (providerId: string) =>
  new OAuth.PKCEClient({
    redirectMethod: OAuth.RedirectMethod.Web,
    providerName: "Teak",
    providerId,
  });

const moveLegacyCredentials = async (): Promise<OAuthCredentials | null> => {
  const entries = Object.entries(await LocalStorage.allItems()).filter(
    ([key]) => key.startsWith(legacyPrefix()),
  );
  let moved: OAuthCredentials | null = null;
  for (const [key, value] of entries) {
    const connection = parseLegacy(value);
    if (connection) {
      const client = legacyClient(connection.providerId);
      const tokens = await client.getTokens();
      if (!moved && tokens?.refreshToken) {
        moved = {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          // Unknown lifetimes count as expired, so the first use refreshes.
          expiresAt: tokens.expiresIn
            ? tokens.updatedAt.getTime() + tokens.expiresIn * 1000
            : 0,
          origin: getApiBaseUrl(),
          issuer: connection.issuer,
          clientId: connection.clientId,
        };
      }
      await client.removeTokens();
    }
    await LocalStorage.removeItem(key);
  }
  if (moved) {
    await LocalStorage.setItem(credentialsKey(), JSON.stringify(moved));
  }
  return moved;
};

const readCredentials = async (): Promise<OAuthCredentials | null> => {
  const saved = await LocalStorage.getItem<string>(credentialsKey());
  if (saved) {
    try {
      return JSON.parse(saved) as OAuthCredentials;
    } catch {
      await LocalStorage.removeItem(credentialsKey());
      return null;
    }
  }
  return moveLegacyCredentials();
};

// Credential work runs one at a time: a refresh rotates the refresh token.
let queue: Promise<unknown> = Promise.resolve();
const lock = <T>(work: () => Promise<T>): Promise<T> => {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
};

let session: OAuthSession | undefined;
const teakSession = (): OAuthSession => {
  session ??= createOAuthSession({
    apiUrl: getApiBaseUrl(),
    surface: "raycast",
    lock,
    store: {
      read: readCredentials,
      write: (credentials) =>
        credentials
          ? LocalStorage.setItem(credentialsKey(), JSON.stringify(credentials))
          : LocalStorage.removeItem(credentialsKey()),
    },
  });
  return session;
};

/**
 * A failure from sign-in in Raycast's terms: discovery and fetch failures
 * (plain errors) mean Teak couldn't be reached.
 */
export const asTeakError = (error: unknown): Error =>
  error instanceof RaycastApiError ||
  (error instanceof TeakApiError && error.kind !== "network")
    ? error
    : new RaycastApiError("NETWORK_ERROR");

let signingIn: Promise<void> | null = null;

/** Opens the browser to sign in, once at a time. */
export const signInTeak = (): Promise<void> => {
  signingIn ??= (async () => {
    // Another command may have signed in meanwhile.
    if (await teakSession().tokenProvider().getAccessToken()) {
      return;
    }
    const { redirectURI } = await browser.authorizationRequest({
      endpoint: getApiBaseUrl(),
      clientId: "teak-raycast",
      scope: "",
    });
    await teakSession().signIn({
      redirectUri: redirectURI,
      // Raycast's redirect page hands back only the code; the state is the
      // one this request sent, which Raycast matched to it.
      authorize: async (url) => {
        const { authorizationCode } = await browser.authorize({
          url: url.href,
        });
        const redirect = new URL(redirectURI);
        redirect.searchParams.set("code", authorizationCode);
        redirect.searchParams.set("state", url.searchParams.get("state") ?? "");
        return redirect;
      },
    });
  })().finally(() => {
    signingIn = null;
  });
  return signingIn;
};

export type AuthMode = "interactive" | "silent";

/**
 * The token provider for API calls. `interactive` opens the browser when
 * there is no usable sign-in; `silent` (no-view commands) reports
 * SIGN_IN_REQUIRED instead.
 */
export const teakTokenProvider = (mode: AuthMode): TokenProvider => {
  const provider = teakSession().tokenProvider();
  const orSignIn = async (token: string | null) => {
    if (token) {
      return token;
    }
    if (mode !== "silent") {
      await signInTeak();
      // Through the provider, so a 401 for this token refreshes it.
      const signedIn = await provider.getAccessToken();
      if (signedIn) {
        return signedIn;
      }
    }
    throw new RaycastApiError("SIGN_IN_REQUIRED", 401);
  };
  return {
    getAccessToken: () =>
      Promise.resolve(provider.getAccessToken())
        .then(orSignIn)
        .catch((error: unknown) => {
          throw asTeakError(error);
        }),
    onUnauthorized: (rejectedToken) =>
      Promise.resolve(provider.onUnauthorized?.(rejectedToken) ?? null)
        .then((token) => (mode === "silent" ? token : orSignIn(token)))
        .catch((error: unknown) => {
          throw asTeakError(error);
        }),
  };
};

/** A usable sign-in, refreshed if it expired; null when there is none. */
export const getTeakAccessToken = (): Promise<string | null> =>
  Promise.resolve(teakSession().tokenProvider().getAccessToken()).catch(
    (error: unknown) => {
      throw asTeakError(error);
    },
  );

export type SignOutResult = OAuthSignOutResult;

/** Disconnects this Mac from Teak and clears its sign-in. */
export const signOutTeak = (): Promise<SignOutResult> =>
  teakSession().signOut();
