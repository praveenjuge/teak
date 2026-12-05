import { APP_API_PATH_PREFIX } from "@teak/convex/shared/appApiContract";
import { parseBearer } from "@teak/convex/shared/bearer";
import { WELL_KNOWN_PATHS } from "@teak/convex/shared/publicApiContract";
import { PUBLIC_API_CORS_HEADERS } from "@teak/convex/shared/publicApiHeaders";
import {
  ACCOUNT_RETRY_AFTER_SECONDS,
  EDGE_RATE_LIMIT_HEADER,
} from "@teak/files-protocol";
import { type AccountRoutingEnv, routeAccount } from "./accountRouteCache";
import { accountRouteKey } from "./accountRouting";
import type { EdgeRateLimitOutcome } from "./edgeRateLimit";
import { answerMcpAtEdge, isMcpPathname } from "./mcpEdge";
import { isPolarEvent, polarEventOwner } from "./polarRouting";
import { planShadow, type ShadowReadsEnv } from "./shadowReads";

export interface ApiProxyEnv extends ShadowReadsEnv, AccountRoutingEnv {
  API_PUBLIC_HOST?: string;
  API_UPSTREAM_ORIGIN?: string;
}

/**
 * Convex documents a 20 MB limit on HTTP action requests; refuse larger
 * bodies here first. Measured against a deployment, Convex accepts bodies up
 * to about 20,480,000 bytes and answers a bare 502 past that, so 20 MiB
 * (20,971,520) let some oversized bodies through to that 502.
 */
export const API_PROXY_MAX_BODY_BYTES = 20_000_000;

export const API_PROXY_DOCUMENT_TTL_SECONDS = 300;

const WELL_KNOWN = new Set<string>(WELL_KNOWN_PATHS);

/**
 * Public, identical-for-everyone documents. The edge answers them for a few
 * minutes; clients get the lifetime Convex chose (five minutes for the OAuth
 * discovery documents, `no-store` for the OpenAPI spec).
 */
const EDGE_CACHED_PATHS = new Set([...WELL_KNOWN, "/api/openapi.json"]);

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "frame-ancestors 'none'",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

const CLIENT_CACHE_CONTROL_HEADER = "X-Teak-Client-Cache-Control";

const isEdgeOwnedHeader = (name: string): boolean =>
  name === "host" ||
  name === "x-real-ip" ||
  name === EDGE_RATE_LIMIT_HEADER ||
  name.startsWith("cf-") ||
  name.startsWith("x-forwarded-");

export const upstreamPathFor = (pathname: string): string | null => {
  if (pathname === "/api") {
    return "/v1";
  }
  if (pathname.startsWith("/api/")) {
    return pathname.slice("/api".length);
  }
  if (isMcpPathname(pathname)) {
    return pathname;
  }
  if (WELL_KNOWN.has(pathname)) {
    return pathname;
  }
  return null;
};

const errorResponse = (status: number, code: string, error: string) =>
  withSecurityHeaders(
    new Response(JSON.stringify({ code, error }), {
      status,
      headers: {
        ...PUBLIC_API_CORS_HEADERS,
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "X-Request-Id": crypto.randomUUID(),
      },
    })
  );

const withSecurityHeaders = (response: Response): Response => {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }
  const clientCacheControl = headers.get(CLIENT_CACHE_CONTROL_HEADER);
  if (clientCacheControl !== null) {
    headers.delete(CLIENT_CACHE_CONTROL_HEADER);
    if (clientCacheControl) {
      headers.set("Cache-Control", clientCacheControl);
    } else {
      headers.delete("Cache-Control");
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

const upstreamHeaders = (
  request: Request,
  publicHost: string,
  attestation: string | null
): Headers => {
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (!isEdgeOwnedHeader(name.toLowerCase())) {
      headers.set(name, value);
    }
  }
  const clientIp = request.headers.get("cf-connecting-ip");
  if (clientIp) {
    headers.set("X-Forwarded-For", clientIp);
    headers.set("X-Real-IP", clientIp);
  }
  headers.set("X-Forwarded-Host", publicHost);
  headers.set("X-Forwarded-Proto", "https");
  if (attestation) {
    headers.set(EDGE_RATE_LIMIT_HEADER, attestation);
  }
  return headers;
};

const declaredBodyTooLarge = (request: Request): boolean => {
  const length = Number(request.headers.get("content-length"));
  return Number.isFinite(length) && length > API_PROXY_MAX_BODY_BYTES;
};

/**
 * Reads a body sent without a Content-Length (chunked), up to the limit.
 * Buffering lets the proxy answer 413 before Convex sees any of it: a stream
 * cut off mid-proxy would surface as a failed fetch, not as this answer.
 * Returns null once the body passes the limit.
 */
const readBodyWithinLimit = async (
  body: ReadableStream<Uint8Array>
): Promise<Uint8Array | null> => {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > API_PROXY_MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

const isEdgeCacheable = (request: Request, url: URL): boolean =>
  request.method === "GET" &&
  EDGE_CACHED_PATHS.has(url.pathname) &&
  !request.headers.has("authorization");

const cacheableCopy = (response: Response): Response => {
  const headers = new Headers(response.headers);
  headers.set(
    CLIENT_CACHE_CONTROL_HEADER,
    response.headers.get("Cache-Control") ?? ""
  );
  headers.set(
    "Cache-Control",
    `public, max-age=${API_PROXY_DOCUMENT_TTL_SECONDS}`
  );
  return new Response(response.body, { status: response.status, headers });
};

/**
 * Sends a request to teak-api over its `EdgeRouter` entrypoint: the same
 * path, query and headers Convex would get. The host is never looked at.
 */
const forwardToTeakApi = async (
  service: NonNullable<AccountRoutingEnv["TEAK_API_EDGE"]>,
  request: Request,
  pathAndQuery: string,
  headers: Headers
): Promise<Response> => {
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  try {
    return withSecurityHeaders(
      await service.fetch(
        new Request(`https://teak-api.internal${pathAndQuery}`, {
          method: request.method,
          headers,
          body: hasBody ? request.body : undefined,
          redirect: "manual",
        })
      )
    );
  } catch {
    return errorResponse(
      502,
      "SERVICE_UNAVAILABLE",
      "The service is unreachable. Retry the request."
    );
  }
};

export const handleApiProxyRequest = async (
  incoming: Request,
  env: ApiProxyEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
  options: {
    cache?: Cache | null;
    fetcher?: typeof fetch;
    rateLimit?: (request: Request) => Promise<EdgeRateLimitOutcome>;
  } = {}
): Promise<Response | null> => {
  const publicHost = env.API_PUBLIC_HOST;
  const upstreamOrigin = env.API_UPSTREAM_ORIGIN;
  if (!(publicHost && upstreamOrigin)) {
    return null;
  }
  const url = new URL(incoming.url);
  if (url.hostname !== publicHost) {
    return null;
  }
  const upstreamPath = upstreamPathFor(url.pathname);
  if (upstreamPath === null) {
    return null;
  }

  const tooLarge = () =>
    errorResponse(413, "CONTENT_TOO_LARGE", "Request body is too large");
  if (declaredBodyTooLarge(incoming)) {
    return tooLarge();
  }

  // Rate-limit first, so a refused caller never makes the Worker buffer a body.
  // The apps' routes are signed in with an AuthKit session, which these
  // limits can't tell from a made-up token; their functions keep the limits
  // they have when the apps call Convex directly. A request without one is
  // limited like any other.
  const isAppSession =
    upstreamPath.startsWith(APP_API_PATH_PREFIX) &&
    parseBearer(incoming.headers.get("authorization")) !== null;
  const rateLimit = isAppSession ? undefined : options.rateLimit;
  let attestation: string | null = null;
  let identity: Parameters<typeof answerMcpAtEdge>[1];
  if (rateLimit) {
    const outcome = await rateLimit(incoming);
    if ("response" in outcome) {
      return withSecurityHeaders(outcome.response);
    }
    attestation = outcome.attestation;
    identity = outcome.identity;
  }

  // A declared length is enforced by the runtime; a chunked body is not.
  let request = incoming;
  if (incoming.body && !incoming.headers.has("content-length")) {
    const body = await readBodyWithinLimit(incoming.body);
    if (!body) {
      return tooLarge();
    }
    request = new Request(incoming, { body });
  }

  if (options.rateLimit && upstreamPath === "/mcp") {
    const answered = await answerMcpAtEdge(request, identity);
    if (answered) {
      return withSecurityHeaders(answered);
    }
  }

  const fetcher = options.fetcher ?? fetch;
  const cache = options.cache ?? null;
  const cacheable = cache !== null && isEdgeCacheable(request, url);
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cacheable) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const hit = withSecurityHeaders(cached);
      hit.headers.set("X-Request-Id", crypto.randomUUID());
      return hit;
    }
  }

  // The account's backend (src/edge/accountRouteCache.ts): teak-api once it
  // moved, Convex before. While it moves, every request waits (503, retry):
  // Convex refuses the account once the move fences it, and teak-api serves
  // it only after the commit.
  // Polar's webhooks name the account in their body (src/edge/polarRouting.ts);
  // one about no account goes to both backends.
  const polar = isPolarEvent(request, upstreamPath);
  const polarOwner = polar ? await polarEventOwner(request) : null;
  const route = cacheable
    ? null
    : await routeAccount(
        env,
        polarOwner
          ? { teakUserId: polarOwner }
          : await accountRouteKey(request, upstreamPath, identity)
      );
  if (route?.backend === "moving") {
    const moving = errorResponse(
      503,
      "SERVICE_UNAVAILABLE",
      "Your account is moving. Try again in a moment."
    );
    moving.headers.set("Retry-After", String(ACCOUNT_RETRY_AFTER_SECONDS));
    return moving;
  }
  // An event about no account (the product catalog) goes to both backends,
  // and Polar is told it arrived only once both took it: otherwise it
  // retries, and each backend takes a repeat as a no-op. teak-api's 501
  // means it takes no writes yet, so it has nothing to keep.
  let catalogOnTeakApi: Promise<boolean> | null = null;
  if (polar && !polarOwner && env.TEAK_API_EDGE) {
    catalogOnTeakApi = forwardToTeakApi(
      env.TEAK_API_EDGE,
      request.clone(),
      upstreamPath,
      upstreamHeaders(request, publicHost, attestation)
    ).then(async (answer) => {
      await answer.body?.cancel();
      return answer.ok || answer.status === 501;
    });
  } else if (route?.backend === "cloudflare" && env.TEAK_API_EDGE) {
    return await forwardToTeakApi(
      env.TEAK_API_EDGE,
      request,
      `${upstreamPath}${url.search}`,
      upstreamHeaders(request, publicHost, attestation)
    );
  }

  // Append the path to the origin rather than resolving it against the
  // origin: resolved, a path like "//evil.example/x" (from "/api//evil...")
  // is protocol-relative and would point the proxy at another host.
  const pinnedOrigin = new URL(upstreamOrigin).origin;
  const upstreamUrl = new URL(`${pinnedOrigin}${upstreamPath}`);
  if (upstreamUrl.origin !== pinnedOrigin) {
    return errorResponse(404, "NOT_FOUND", "Not found");
  }
  upstreamUrl.search = url.search;
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  // Planned before the body goes upstream: a shadowed read keeps a copy.
  // Only for an account Convex serves: a moving or moved one has no copy.
  const shadow =
    route === null || route.backend === "convex"
      ? planShadow(env, ctx, request, upstreamPath, identity)
      : null;

  let upstream: Response;
  try {
    upstream = await fetcher(upstreamUrl.toString(), {
      method: request.method,
      headers: upstreamHeaders(request, publicHost, attestation),
      body: hasBody ? request.body : undefined,
      redirect: "manual",
    });
  } catch {
    return errorResponse(
      502,
      "SERVICE_UNAVAILABLE",
      "The service is unreachable. Retry the request."
    );
  }

  if (catalogOnTeakApi && !(await catalogOnTeakApi) && upstream.ok) {
    await upstream.body?.cancel();
    return errorResponse(
      502,
      "SERVICE_UNAVAILABLE",
      "teak-api didn't take the event. Retry the request."
    );
  }

  if (cacheable && upstream.status === 200) {
    const [forClient, forCache] = upstream.body
      ? upstream.body.tee()
      : [null, null];
    ctx.waitUntil(
      cache.put(cacheKey, cacheableCopy(new Response(forCache, upstream)))
    );
    return withSecurityHeaders(new Response(forClient, upstream));
  }

  return withSecurityHeaders(shadow ? shadow.afterAnswer(upstream) : upstream);
};
