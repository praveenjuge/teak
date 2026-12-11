import { Context, Effect, Layer } from "effect";
import type { TeakClient } from "teak-sdk";
import {
  beginOAuthSignIn,
  getOAuthState,
  initializeAuth,
  type OAuthState,
  signOutOAuth,
  teakClient,
} from "./oauthAuth";

/**
 * The extension's sign-in, as the background's Effect code reaches it. The
 * OAuth flow itself stays in `oauthAuth.ts`, which the popup also loads.
 */
export class Auth extends Context.Service<
  Auth,
  {
    readonly beginSignIn: Effect.Effect<void>;
    readonly client: (options?: {
      ownerId?: string;
      retries?: number;
    }) => TeakClient;
    readonly initialize: Effect.Effect<void>;
    readonly signOut: Effect.Effect<void>;
    readonly state: Effect.Effect<OAuthState>;
  }
>()("teak/extension/Auth") {
  static readonly layer = Layer.succeed(
    Auth,
    Auth.of({
      beginSignIn: Effect.promise(beginOAuthSignIn),
      client: teakClient,
      initialize: Effect.promise(initializeAuth).pipe(Effect.asVoid),
      signOut: Effect.promise(signOutOAuth),
      state: Effect.promise(getOAuthState),
    })
  );
}
