import type { AuthDiscovery } from "./authDiscovery";
import type { TokenProvider } from "./index";
import type {
  OAuthCredentials,
  OAuthSessionOptions,
  OAuthSignInInput,
  OAuthSignOutResult,
} from "./oauthCredentials";
import { runOAuth } from "./oauthHttp";
import { makeOAuthSession } from "./oauthSessionEffect";

export * from "./oauthCredentials";

/**
 * One OAuth sign-in for a Teak client, for Promise callers: the token
 * provider that refreshes it, sign-in and sign-out. See
 * {@link makeOAuthSession} for the same session as Effects.
 */
export const createOAuthSession = (options: OAuthSessionOptions) => {
  const session = makeOAuthSession(options);

  /**
   * A token provider over the saved sign-in. With `ownerId`, a sign-in for
   * another account is refused instead of used.
   */
  const tokenProvider = (
    providerOptions: { ownerId?: string } = {}
  ): TokenProvider => ({
    getAccessToken: () => runOAuth(session.accessToken(providerOptions)),
    onUnauthorized: (rejectedToken) =>
      runOAuth(session.accessToken({ ...providerOptions, rejectedToken })),
  });

  return {
    discover: (forceRefresh = false): Promise<AuthDiscovery> =>
      runOAuth(session.discover(forceRefresh)),
    signIn: (input: OAuthSignInInput): Promise<OAuthCredentials> =>
      runOAuth(session.signIn(input)),
    signOut: (): Promise<OAuthSignOutResult> => runOAuth(session.signOut),
    tokenProvider,
  };
};

export type OAuthSession = ReturnType<typeof createOAuthSession>;
