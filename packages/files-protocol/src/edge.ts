// What the Core Worker's edge proxy shares with other packages: the op
// that drops edge identity cache entries, and the rate-limit attestation
// MCP tool calls forward.

const EDGE_IDENTITY_PURGE_MAX_KEYS = 100;

/** `purge-edge-identity`: edge identity cache entries the backend drops. */
export interface FilesEdgeIdentityPurgeParams {
  keys: string[];
}

export interface FilesEdgeIdentityPurgeResult {
  purged: number;
}

const PURGEABLE_KEY = /^(key:[0-9a-f]{64}|workos:user_[0-9A-Za-z]{1,64})$/u;

/** The keys of a purge, or null when any isn't an edge identity entry. */
export const parseEdgeIdentityPurgeKeys = (value: unknown): string[] | null =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= EDGE_IDENTITY_PURGE_MAX_KEYS &&
  value.every((key) => typeof key === "string" && PURGEABLE_KEY.test(key))
    ? (value as string[])
    : null;

/**
 * The edge rate-limit attestation: the edge proxy tells the backend it has
 * already charged a request to its user's edge limit, so the backend skips
 * its own per-request charge. It binds to the request's credential (the SHA-256 hex
 * digest of its `Authorization` header value) and a short expiry, so it
 * cannot be moved to another credential and goes stale quickly. MCP tool
 * calls forward it with the same `Authorization` header.
 */
export const EDGE_RATE_LIMIT_HEADER = "x-teak-edge-rate-limit" as const;

export const EDGE_RATE_LIMIT_MAX_TTL_SECONDS = 60;

/**
 * Which edge limit an attested request was charged to: its owner's
 * (`API_REQUEST_LIMITER`), or the unknown-credential limit by address. Only
 * an owner charge covers the backend's per-user API limit; an unknown
 * credential can still turn out valid (a key the edge hasn't learned yet), so
 * that attestation only covers the shared invalid-credential bucket.
 */
export type EdgeRateLimitCharge = "owner" | "unknown_credential";

export const buildEdgeRateLimitSigningPayload = ({
  charge = "owner",
  credentialSha256,
  expiresAt,
}: {
  charge?: EdgeRateLimitCharge;
  credentialSha256: string;
  expiresAt: string;
}): string =>
  [
    charge === "owner"
      ? "edge-rate-limit"
      : "edge-rate-limit-unknown-credential",
    "1",
    expiresAt,
    credentialSha256,
  ].join("\n");

export const parseEdgeRateLimitAttestation = (
  value: string | null
): { expiresAt: string; signature: string } | null => {
  const match = /^(\d{1,12})\.([0-9a-f]{64})$/u.exec(value ?? "");
  return match?.[1] && match[2]
    ? { expiresAt: match[1], signature: match[2] }
    : null;
};
