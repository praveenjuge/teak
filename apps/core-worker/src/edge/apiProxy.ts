import { APP_API_PATH_PREFIX } from "@teak/convex/shared/appApiContract";
import { parseBearer } from "@teak/convex/shared/bearer";
import { WELL_KNOWN_PATHS } from "@teak/convex/shared/publicApiContract";
import { PUBLIC_API_CORS_HEADERS } from "@teak/convex/shared/publicApiHeaders";
import {
  EDGE_RATE_LIMIT_HEADER,
  TEAK_API_EDGE_ORIGIN,
  type TeakApiEdgeIdentityLookup,
} from "@teak/files-protocol";
import type { EdgeRateLimitOutcome } from "./edgeRateLimit";
import { answerMcpAtEdge, isMcpPathname } from "./mcpEdge";

/** teak-api's `EdgeRouter` entrypoint, over a service binding. */
export interface TeakApiEdge {
  fetch: (request: Request) => Promise<Response>;
  /** The Teak user ID a credential belongs to, for the edge's rate limits. */
  identity: (lookup: TeakApiEdgeIdentityLookup) => Promise<string | null>;
}

// The deployment picks the backend: Teak's own deployment and the local
// stack bind teak-api (`TEAK_API_EDGE`) and every request goes there;
// self-host binds nothing and sends it to `API_UPSTREAM_ORIGIN` (Convex).
export interface ApiProxyEnv {
  API_PUBLIC_HOST?: string;
  API_UPSTREAM_ORIGIN?: string;
  TEAK_API_EDGE?: TeakApiEdge;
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
 * minutes; clients get the lifetime the backend chose (five minutes for the
 * OAuth discovery documents, `no-store` for the OpenAPI spec).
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
 * Where the request goes: teak-api over its binding (the host is never
 * looked at), else the pinned upstream origin. Null for a path that would
 * leave that origin.
 */
const upstreamTarget = (
  env: ApiProxyEnv,
  upstreamPath: string,
  search: string
): string | null => {
  if (env.TEAK_API_EDGE) {
    return `${TEAK_API_EDGE_ORIGIN}${upstreamPath}${search}`;
  }
  // Append the path to the origin rather than resolving it against the
  // origin: resolved, a path like "//evil.example/x" (from "/api//evil...")
  // is protocol-relative and would point the proxy at another host.
  if (!env.API_UPSTREAM_ORIGIN) {
    return null;
  }
  const pinnedOrigin = new URL(env.API_UPSTREAM_ORIGIN).origin;
  const upstreamUrl = new URL(`${pinnedOrigin}${upstreamPath}`);
  if (upstreamUrl.origin !== pinnedOrigin) {
    return null;
  }
  upstreamUrl.search = search;
  return upstreamUrl.toString();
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
  if (!(publicHost && (env.TEAK_API_EDGE || env.API_UPSTREAM_ORIGIN))) {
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

  const target = upstreamTarget(env, upstreamPath, url.search);
  if (target === null) {
    return errorResponse(404, "NOT_FOUND", "Not found");
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const init: RequestInit = {
    method: request.method,
    headers: upstreamHeaders(request, publicHost, attestation),
    body: hasBody ? request.body : undefined,
    redirect: "manual",
  };

  let upstream: Response;
  try {
    upstream = env.TEAK_API_EDGE
      ? await env.TEAK_API_EDGE.fetch(new Request(target, init))
      : await fetcher(target, init);
  } catch {
    return errorResponse(
      502,
      "SERVICE_UNAVAILABLE",
      "The service is unreachable. Retry the request."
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

  return withSecurityHeaders(upstream);
};
