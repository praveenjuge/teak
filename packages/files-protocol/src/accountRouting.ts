// Which backend serves an account while Teak moves off Convex (Stage C).
// teak-api keeps the routing table in D1 `accounts` and answers lookups over
// its `EdgeRouter` entrypoint; the Core Worker's edge proxy, Save by email and
// Polar's webhooks ask it per request. A move flips an account from `convex`
// through `moving` to `cloudflare`.

export const ACCOUNT_BACKENDS = ["convex", "moving", "cloudflare"] as const;

export type AccountBackend = (typeof ACCOUNT_BACKENDS)[number];

/** Where an account the table doesn't know goes: a new account. */
export type NewAccountBackend = Exclude<AccountBackend, "moving">;

export const isAccountBackend = (value: unknown): value is AccountBackend =>
  typeof value === "string" &&
  (ACCOUNT_BACKENDS as readonly string[]).includes(value);

/**
 * How long the edge keeps a lookup's answer. A move waits a little longer
 * than this after each flip, so every edge has the new backend before the
 * next step runs.
 */
export const ACCOUNT_ROUTE_CACHE_MS = 15_000;

/**
 * The Retry-After, in seconds, of a 503 that asks a caller to try again
 * while its account's backend changes: a write during a move, or sign-in in
 * the moment an edge still has the old backend.
 */
export const ACCOUNT_RETRY_AFTER_SECONDS = 5;

/** What a request names its account by, as the edge can tell. */
export type AccountRouteKey =
  /** A verified Connect token's user, or an AuthKit session's `sub`. */
  | { workosUserId: string }
  /** An owner the edge already resolved (an API key Convex knows). */
  | { teakUserId: string }
  /** The SHA-256 of an API key, which teak-api may hold in D1. */
  | { apiKeyHash: string }
  /** Save by email's verified sender. */
  | { sender: string }
  /** No account: discovery, health, signed-out app calls. */
  | { none: true };

export interface AccountRoute {
  backend: AccountBackend;
  /** False when the table had no row and the new-account default answered. */
  known: boolean;
  teakUserId: string | null;
}

/** teak-api's `EdgeRouter` entrypoint, over a service binding. */
export interface AccountRouterService {
  fetch: (request: Request) => Promise<Response>;
  route: (key: AccountRouteKey) => Promise<AccountRoute>;
}
