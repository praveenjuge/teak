import { EDGE_RATE_LIMIT_HEADER } from "@teak/files-protocol";
import { APP_API_PATH_PREFIX } from "@teak/shared/appApiContract";
import { parseBearer } from "@teak/shared/bearer";
import { WELL_KNOWN_PATHS } from "@teak/shared/publicApiContract";
import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/publicApiHeaders";
import { claimsSessionIssuer } from "@teak/shared/workosApi";
import type { EdgeIdentityLookup } from "./edgeIdentity";
import type { EdgeRateLimitOutcome } from "./edgeRateLimit";
import { answerMcpAtEdge, isMcpPathname } from "./mcpEdge";

/**
 * The backend half of this Worker, as the edge calls it (`backendEdge` in
 * src/index.ts): its app, and who a credential belongs to.
 */
export interface BackendEdge {
  fetch: (request: Request) => Promise<Response>;
  /** The Teak user ID a credential belongs to, for the edge's rate limits. */
  identity: (lookup: EdgeIdentityLookup) => Promise<string | null>;
}

// Every request goes to the backend; a deployment without `API_PUBLIC_HOST`
// serves no API.
export interface ApiProxyEnv {
  API_PUBLIC_HOST?: string;
  BACKEND?: BackendEdge;
  /** AuthKit's client, whose session tokens the Teak apps send to `/v1`. */
  WORKOS_CLIENT_ID?: string;
}

/**
 * The origin the proxy puts on the requests it hands the backend app, in the
 * same Worker. It never resolves: the backend only reads the path.
 */
export const IN_WORKER_BACKEND_ORIGIN = "https://backend.internal";

/** The largest request body the proxy hands the backend. */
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
 * Buffering lets the proxy answer 413 before the backend sees any of it: a stream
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

export const handleApiProxyRequest = async (
  incoming: Request,
  env: ApiProxyEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
  options: {
    cache?: Cache | null;
    rateLimit?: (request: Request) => Promise<EdgeRateLimitOutcome>;
  } = {}
): Promise<Response | null> => {
  const publicHost = env.API_PUBLIC_HOST;
  const backend = env.BACKEND;
  if (!(publicHost && backend)) {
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
  // The apps sign in with an AuthKit session, on their app API routes and on
  // `/v1`, which these limits can't tell from a made-up token; the backend
  // keeps their limits as it does when the apps call it directly, and limits
  // a token that isn't a session as any other. A request without one is
  // limited like any other.
  const bearer = parseBearer(incoming.headers.get("authorization"));
  const isAppSession =
    bearer !== null &&
    (upstreamPath.startsWith(APP_API_PATH_PREFIX) ||
      (env.WORKOS_CLIENT_ID !== undefined &&
        claimsSessionIssuer(bearer, env.WORKOS_CLIENT_ID)));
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

  const target = `${IN_WORKER_BACKEND_ORIGIN}${upstreamPath}${url.search}`;
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const init: RequestInit = {
    method: request.method,
    headers: upstreamHeaders(request, publicHost, attestation),
    body: hasBody ? request.body : undefined,
    redirect: "manual",
  };

  let upstream: Response;
  try {
    upstream = await backend.fetch(new Request(target, init));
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
