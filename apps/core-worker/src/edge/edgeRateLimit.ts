import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/publicApiHeaders";
import { Effect, Result } from "effect";
import type { EdgeHandoff } from "../backend/auth/edgeHandoff";
import type { V1Caller, V1Refusal } from "../backend/auth/v1Caller";
import type { WorkosResource } from "../backend/auth/workosConnectTokens";
import { uuidUnsafe } from "../services/crypto";
import { type ApiProxyEnv, isMcpPathname, upstreamPathFor } from "./apiProxy";

// The edge's request limits on the API and MCP. A request with a credential
// is checked once, here, by the backend's own `authorizeV1`; a caller it
// finds is charged to their limit, by Teak user, and one it refuses to the
// unknown-credential limit, by address. A request without one is charged by
// address. The caller and the charge go to the backend with the request
// (`EdgeHandoff`), so it neither checks the credential nor charges a limit
// twice. Teak's apps, signed in with a session, skip these limits
// (src/edge/apiProxy.ts).

export interface RateLimiter {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
}

export interface EdgeRateLimitEnv extends ApiProxyEnv {
  API_REQUEST_LIMITER?: RateLimiter;
  UNKNOWN_CREDENTIAL_LIMITER?: RateLimiter;
}

/** The backend's caller check (`backendEdge(...).authorize`). */
export type EdgeAuthorize = (
  request: Request,
  resource: WorkosResource
) => Promise<V1Caller | V1Refusal>;

export const EDGE_API_REQUEST_LIMIT = 120;
export const EDGE_UNKNOWN_CREDENTIAL_LIMIT = 60;
export const EDGE_RATE_LIMIT_PERIOD_SECONDS = 60;

/**
 * JSON-RPC error code for an MCP request refused by the edge limit. MCP
 * reserves -32000 to -32099 and asks for application codes outside the
 * JSON-RPC range (-32768 to -32000).
 */
export const MCP_EDGE_RATE_LIMITED_CODE = -31_429;

export type EdgeRateLimitOutcome =
  | { response: Response }
  | { handoff: EdgeHandoff };

const IPV4_MAPPED_REGEX = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/u;
const HEXTET_REGEX = /^[0-9a-f]{1,4}$/u;

/**
 * The address a limit counts against. A host is routinely handed a whole
 * IPv6 /64, so an IPv6 client is one bucket per /64: otherwise it could take
 * a fresh address, and a fresh bucket, for every request.
 */
export const addressBucket = (address: string): string => {
  const lower = address.trim().toLowerCase();
  if (!lower.includes(":")) {
    return lower;
  }
  const mapped = IPV4_MAPPED_REGEX.exec(lower);
  if (mapped?.[1]) {
    return mapped[1];
  }
  const halves = lower.split("::");
  if (halves.length > 2) {
    return lower;
  }
  const groupsOf = (part: string | undefined): string[] =>
    part ? part.split(":") : [];
  const head = groupsOf(halves[0]);
  const tail = groupsOf(halves[1]);
  // An embedded IPv4 tail fills the last two groups, past the /64.
  const width = (groups: string[]) =>
    groups.reduce((total, group) => total + (group.includes(".") ? 2 : 1), 0);
  const missing = 8 - width(head) - width(tail);
  if (halves.length === 1 ? missing !== 0 : missing < 1) {
    return lower;
  }
  const groups = [
    ...head,
    ...new Array<string>(Math.max(missing, 0)).fill("0"),
    ...tail,
  ];
  const prefix = groups.slice(0, 4);
  if (!prefix.every((group) => HEXTET_REGEX.test(group))) {
    return lower;
  }
  return `${prefix.map((group) => Number.parseInt(group, 16).toString(16)).join(":")}::/64`;
};

export const addressKey = (request: Request): `ip:${string}` =>
  `ip:${addressBucket(request.headers.get("cf-connecting-ip") ?? "unknown")}`;

/** Whether the request reaches MCP: `/mcp`, or `/api/mcp` on the API host. */
const isMcpPath = (request: Request): boolean => {
  const upstream = upstreamPathFor(new URL(request.url).pathname);
  return upstream !== null && isMcpPathname(upstream);
};

const MAX_MCP_BODY_BYTES = 64 * 1024;
export const MCP_BODY_READ_TIMEOUT_MS = 1000;

const readJsonRpcBody = (request: Request) =>
  Effect.suspend(() => {
    const reader =
      request.method === "POST" ? request.clone().body?.getReader() : undefined;
    if (!reader) {
      return Effect.succeed(undefined);
    }
    return Effect.gen(function* () {
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const read = yield* Effect.tryPromise(() => reader.read());
        if (read.done) {
          return yield* Effect.try(
            () =>
              JSON.parse(new TextDecoder().decode(concat(chunks))) as unknown
          );
        }
        size += read.value.byteLength;
        if (size > MAX_MCP_BODY_BYTES) {
          return null;
        }
        chunks.push(read.value);
      }
    }).pipe(
      Effect.catch(() => Effect.succeed(null)),
      Effect.timeoutOrElse({
        duration: MCP_BODY_READ_TIMEOUT_MS,
        orElse: () => Effect.succeed(undefined),
      }),
      // Canceling one tee branch can wait for the other, still unread branch.
      Effect.ensuring(
        Effect.sync(() => {
          reader.cancel().catch(() => undefined);
        })
      )
    );
  });

const concat = (chunks: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(
    chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
  );
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
};

const isNotification = (body: unknown): boolean =>
  Boolean(body) &&
  typeof body === "object" &&
  !Array.isArray(body) &&
  typeof (body as { method?: unknown }).method === "string" &&
  !("id" in (body as object));

const jsonRpcId = (body: unknown): string | number | undefined => {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const { id } = body as { id?: unknown };
    if (typeof id === "string" || typeof id === "number") {
      return id;
    }
  }
};

/**
 * An MCP request's 429: a JSON-RPC error answering `body`'s id, or no body
 * at all for a notification, which JSON-RPC never answers. The edge and the
 * backend's exact limit (src/backend/mcp/server.ts) both refuse with it.
 */
export const jsonRpcRateLimited = (
  body: unknown,
  headers: Record<string, string>,
  retryAt: number
): Response => {
  const answer = {
    ...PUBLIC_API_CORS_HEADERS,
    "Cache-Control": "no-store",
    "X-Request-Id": uuidUnsafe(),
    ...headers,
  };
  if (isNotification(body)) {
    return new Response(null, { status: 429, headers: answer });
  }
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      // JSON-RPC answers a request whose id cannot be read with null.
      id: jsonRpcId(body) ?? null,
      error: {
        code: MCP_EDGE_RATE_LIMITED_CODE,
        message: "Too many requests",
        data: { retryAt },
      },
    }),
    {
      status: 429,
      headers: { ...answer, "Content-Type": "application/json; charset=utf-8" },
    }
  );
};

const rateLimitedResponse = Effect.fnUntraced(function* (
  request: Request,
  limit: number
) {
  const retryAfter = String(EDGE_RATE_LIMIT_PERIOD_SECONDS);
  const retryAt = Date.now() + EDGE_RATE_LIMIT_PERIOD_SECONDS * 1000;
  if (isMcpPath(request)) {
    return jsonRpcRateLimited(
      yield* readJsonRpcBody(request),
      { "Retry-After": retryAfter },
      retryAt
    );
  }
  return new Response(
    JSON.stringify({
      code: "RATE_LIMITED",
      error: "Too many requests",
      retryAt,
    }),
    {
      status: 429,
      headers: {
        ...PUBLIC_API_CORS_HEADERS,
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "RateLimit-Limit": String(limit),
        "RateLimit-Remaining": "0",
        "RateLimit-Reset": retryAfter,
        "Retry-After": retryAfter,
        "X-Request-Id": uuidUnsafe(),
      },
    }
  );
});

const charged = Effect.fnUntraced(function* (
  request: Request,
  limiter: RateLimiter | undefined,
  key: string,
  limit: number,
  handoff: EdgeHandoff
): Effect.fn.Return<EdgeRateLimitOutcome> {
  // Without a limiter, or when it fails, nothing is charged here and the
  // backend charges its own limits.
  if (!limiter) {
    return { handoff: { ...handoff, charge: null } };
  }
  const limited = yield* Effect.result(
    Effect.tryPromise(() => limiter.limit({ key }))
  );
  if (Result.isFailure(limited)) {
    return { handoff: { ...handoff, charge: null } };
  }
  return limited.success.success
    ? { handoff }
    : { response: yield* rateLimitedResponse(request, limit) };
});

export const applyEdgeRateLimit = (
  request: Request,
  env: EdgeRateLimitEnv,
  authorize: EdgeAuthorize
): Promise<EdgeRateLimitOutcome> =>
  Effect.runPromise(
    Effect.gen(function* (): Effect.fn.Return<EdgeRateLimitOutcome> {
      // Preflights carry no credential and are cached by browsers for a day.
      if (request.method === "OPTIONS") {
        return { handoff: { charge: null } };
      }
      if (!request.headers.has("authorization")) {
        return yield* charged(
          request,
          env.API_REQUEST_LIMITER,
          addressKey(request),
          EDGE_API_REQUEST_LIMIT,
          { charge: null }
        );
      }
      const resource: WorkosResource = isMcpPath(request) ? "mcp" : "api";
      const authorized = yield* Effect.result(
        Effect.tryPromise(() => authorize(request, resource))
      );
      if (Result.isFailure(authorized)) {
        // The backend checks it again, and answers for what failed.
        return yield* charged(
          request,
          env.UNKNOWN_CREDENTIAL_LIMITER,
          addressKey(request),
          EDGE_UNKNOWN_CREDENTIAL_LIMIT,
          { charge: null }
        );
      }
      const result = authorized.success;
      const auth = { resource, result };
      if ("teakUserId" in result) {
        return yield* charged(
          request,
          env.API_REQUEST_LIMITER,
          `user:${result.teakUserId}`,
          EDGE_API_REQUEST_LIMIT,
          { auth, charge: "owner" }
        );
      }
      return yield* charged(
        request,
        env.UNKNOWN_CREDENTIAL_LIMITER,
        addressKey(request),
        EDGE_UNKNOWN_CREDENTIAL_LIMIT,
        { auth, charge: "unknown_credential" }
      );
    })
  );
