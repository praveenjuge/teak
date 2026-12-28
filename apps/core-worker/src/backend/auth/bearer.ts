import { isWellFormedApiKey } from "@teak/shared/apiKeyFormat";

export const MAX_BEARER_LENGTH = 16_384;

export const parseBearer = (
  authorization: string | null | undefined
): string | null => {
  const [scheme, token] = (authorization ?? "").trim().split(/\s+/u, 2);
  return scheme?.toLowerCase() === "bearer" && token ? token : null;
};

export const looksLikeAccessToken = (token: string): boolean =>
  token.length <= MAX_BEARER_LENGTH && token.split(".").length === 3;

export type BearerCredentialKind =
  | "missing"
  | "api_key"
  | "workos_connect"
  | "malformed";

export const bearerCredentialKind = (
  token: string | null
): BearerCredentialKind => {
  if (!token) {
    return "missing";
  }
  if (isWellFormedApiKey(token)) {
    return "api_key";
  }
  return looksLikeAccessToken(token) ? "workos_connect" : "malformed";
};
