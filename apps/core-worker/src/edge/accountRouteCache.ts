import {
  ACCOUNT_ROUTE_CACHE_MS,
  type AccountRoute,
  type AccountRouteKey,
  type AccountRouterService,
} from "@teak/files-protocol";

// Which backend serves the account a request names, while accounts move off
// Convex: teak-api's routing table (apps/api-worker, src/router/accounts.ts)
// answers over the `TEAK_API_EDGE` service binding, and each isolate keeps
// an answer for `ACCOUNT_ROUTE_CACHE_MS`, which the move job waits out after
// each change. Without the binding, everything stays on Convex. A lookup
// that fails answers with the last known backend, else Convex.

export interface AccountRoutingEnv {
  TEAK_API_EDGE?: AccountRouterService;
}

interface CachedRoute {
  route: AccountRoute;
  until: number;
}

const MAX_CACHED_ROUTES = 10_000;
const cache = new Map<string, CachedRoute>();

/** Empties the isolate's routes (tests). */
export const clearAccountRoutes = () => cache.clear();

const cacheKeyFor = (key: AccountRouteKey): string => {
  if ("teakUserId" in key) {
    return `user:${key.teakUserId}`;
  }
  if ("workosUserId" in key) {
    return `workos:${key.workosUserId}`;
  }
  if ("apiKeyHash" in key) {
    return `key:${key.apiKeyHash}`;
  }
  if ("sender" in key) {
    return `sender:${key.sender.toLowerCase()}`;
  }
  return "none";
};

const CONVEX: AccountRoute = {
  backend: "convex",
  known: false,
  teakUserId: null,
};

/**
 * The backend for `key`, or null without a router. A new account born on
 * teak-api isn't kept, so its first requests see its row as soon as sign-in
 * writes it.
 */
export const routeAccount = async (
  env: AccountRoutingEnv,
  key: AccountRouteKey,
  now: number = Date.now()
): Promise<AccountRoute | null> => {
  const router = env.TEAK_API_EDGE;
  if (!router) {
    return null;
  }
  const cacheKey = cacheKeyFor(key);
  const cached = cache.get(cacheKey);
  if (cached && cached.until > now) {
    return cached.route;
  }
  let route: AccountRoute;
  try {
    route = await router.route(key);
  } catch (error) {
    console.warn("[edge] account route lookup failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return cached?.route ?? CONVEX;
  }
  if (route.known || route.backend !== "cloudflare") {
    if (cache.size >= MAX_CACHED_ROUTES) {
      cache.clear();
    }
    cache.set(cacheKey, { route, until: now + ACCOUNT_ROUTE_CACHE_MS });
  }
  return route;
};
