import { Context, type Effect, Layer } from "effect";
import type { TeakEffectClient } from "teak-sdk/effect";
import {
  type AuthFailed,
  beginOAuthSignIn,
  currentAccessToken,
  getOAuthState,
  initializeAuth,
  type OAuthState,
  signOutOAuth,
  teakEffectClient,
} from "./oauthAuth";

/**
 * The extension's sign-in, as the background's Effect code reaches it. The
 * OAuth flow itself stays in `oauthAuth.ts`, which the popup also loads.
 */
export class Auth extends Context.Service<
  Auth,
  {
    readonly beginSignIn: Effect.Effect<void, AuthFailed>;
    readonly client: (options?: {
      ownerId?: string;
      retries?: number;
    }) => TeakEffectClient;
    readonly initialize: Effect.Effect<void>;
    readonly signOut: Effect.Effect<string | undefined, AuthFailed>;
    readonly state: Effect.Effect<OAuthState, AuthFailed>;
    /** The access token for the live socket, or null when signed out. */
    readonly token: Effect.Effect<string | null>;
  }
>()("teak/extension/Auth") {
  static readonly layer = Layer.succeed(
    Auth,
    Auth.of({
      beginSignIn: beginOAuthSignIn,
      client: teakEffectClient,
      initialize: initializeAuth,
      signOut: signOutOAuth,
      state: getOAuthState,
      token: currentAccessToken,
    })
  );
}
