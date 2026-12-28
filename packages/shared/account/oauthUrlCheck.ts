import { Data, Result } from "effect";
import { isUnsafeOAuthUrl } from "./oauthHosts";

export class OAuthUrlRefused extends Data.TaggedError("OAuthUrlRefused")<{
  readonly message: string;
}> {}

/** A URL sign-in may use: safe HTTPS, or loopback when `local`. */
export const checkOAuthUrl = (
  raw: unknown,
  local = false
): Result.Result<URL, OAuthUrlRefused> => {
  const refuse = (message: string) =>
    Result.fail(new OAuthUrlRefused({ message }));
  if (typeof raw !== "string") {
    return refuse("Missing OAuth discovery URL");
  }
  const url = URL.parse(raw);
  if (!url) {
    return refuse("Invalid URL");
  }
  return isUnsafeOAuthUrl(url, local)
    ? refuse("Unsafe OAuth discovery URL")
    : Result.succeed(url);
};
