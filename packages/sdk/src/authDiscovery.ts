import type { OAuthSurface } from "@teak/shared/account/oauthSurfaces";
import { authServer } from "./authServer";
import { runOAuth } from "./oauthHttp";

export {
  OAUTH_SURFACES,
  type OAuthSurface,
} from "@teak/shared/account/oauthSurfaces";
export { validateOAuthUrl } from "@teak/shared/account/oauthUrl";

export interface AuthDiscovery {
  readonly authorizationEndpoint: string;
  readonly clients: Readonly<Record<OAuthSurface, string>>;
  readonly issuer: string;
  readonly resource: string;
  readonly tokenEndpoint: string;
}

export interface DiscoveryOptions {
  fetch?: typeof fetch;
  forceRefresh?: boolean;
  localIssuer?: string;
  timeoutMs?: number;
}

/** The Promise form of {@link authServer}. */
export function discoverAuthServer(
  siteUrl: string,
  options: DiscoveryOptions = {}
): Promise<AuthDiscovery> {
  return runOAuth(authServer(siteUrl, options));
}
