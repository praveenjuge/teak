import { Result } from "effect";
import { isUnsafeOAuthUrl } from "./oauthHosts";
import { checkOAuthUrl } from "./oauthUrlCheck";

export { isLoopbackHostname } from "./oauthHosts";

/** `checkOAuthUrl` for code that isn't an Effect: throws the refusal. */
export const validateOAuthUrl = (raw: unknown, local = false): URL =>
  Result.getOrThrow(checkOAuthUrl(raw, local));

/**
 * Whether a value is a WorkOS issuer Teak trusts: a safe HTTPS origin with
 * no path, port or credentials, written exactly as its origin.
 */
export const isWorkosIssuer = (value: string): boolean => {
  if (typeof value !== "string" || !URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  return !isUnsafeOAuthUrl(url, false) && url.origin === value && !url.port;
};
