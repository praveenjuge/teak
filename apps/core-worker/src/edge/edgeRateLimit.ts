import {
  buildEdgeRateLimitSigningPayload,
  EDGE_RATE_LIMIT_MAX_TTL_SECONDS,
  type EdgeRateLimitCharge,
  hmacSha256Hex,
  sha256Hex,
} from "@teak/files-protocol";
import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/publicApiHeaders";
import {
  addressKey,
  type EdgeIdentity,
  type EdgeIdentityDeps,
  type EdgeIdentityEnv,
  resolveEdgeIdentity,
} from "./edgeIdentity";
import { isMcpPathname } from "./mcpEdge";

export interface RateLimiter {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
}

export interface EdgeRateLimitEnv extends EdgeIdentityEnv {
  API_REQUEST_LIMITER?: RateLimiter;
  /** Signs the attestation the backend checks before trusting the edge's charge. */
  FILES_SIGNING_SECRET: string;
  UNKNOWN_CREDENTIAL_LIMITER?: RateLimiter;
}

export const EDGE_API_REQUEST_LIMIT = 120;
export const EDGE_UNKNOWN_CREDENTIAL_LIMIT = 60;
export const EDGE_RATE_LIMIT_PERIOD_SECONDS = 60;

/**
 * JSON-RPC error code for an MCP request refused by the edge limit. MCP
 * reserves -32000 to -32099 and asks for application codes outside the
 * JSON-RPC range (-32768 to -32000).
 */
export const MCP_EDGE_RATE_LIMITED_CODE = -31_429;

const MAX_MCP_BODY_BYTES = 64 * 1024;
export const MCP_BODY_READ_TIMEOUT_MS = 1000;

export type EdgeRateLimitOutcome =
  | { response: Response }
  | {
      attestation: string | null;
      identity?: Extract<EdgeIdentity, { key: `user:${string}` }>;
    };

const isMcpPath = (request: Request): boolean =>
  isMcpPathname(new URL(request.url).pathname);

const peekBody = async <T>(
  request: Request,
  fallback: T,
  onChunk: (chunk: Uint8Array, done: boolean) => T | undefined
): Promise<T> => {
  const reader =
    request.method === "POST" ? request.clone().body?.getReader() : undefined;
  if (!reader) {
    return fallback;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), MCP_BODY_READ_TIMEOUT_MS);
  });
  let size = 0;
  try {
    for (;;) {
      const read = await Promise.race([reader.read(), timedOut]);
      if (read === "timeout") {
        return fallback;
      }
      const chunk = read.value ?? new Uint8Array();
      const result = onChunk(chunk, read.done);
      if (result !== undefined) {
        return result;
      }
      size += chunk.byteLength;
      if (read.done || size > MAX_MCP_BODY_BYTES) {
        return fallback;
      }
    }
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
    reader.cancel().catch(() => undefined);
  }
};

const readJsonRpcBody = (request: Request): Promise<unknown> => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  return peekBody<unknown>(request, undefined, (chunk, done) => {
    chunks.push(chunk);
    size += chunk.byteLength;
    if (size > MAX_MCP_BODY_BYTES) {
      return null;
    }
    if (!done) {
      return;
    }
    try {
      return JSON.parse(new TextDecoder().decode(concat(chunks)));
    } catch {
      return null;
    }
  });
};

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

const mayBeJsonArrayBody = (request: Request): Promise<boolean> => {
  if (request.method !== "POST" || !request.body) {
    return Promise.resolve(false);
  }
  const decoder = new TextDecoder();
  return peekBody(request, true, (chunk, done) => {
    const text = decoder.decode(chunk, { stream: !done }).trimStart();
    if (text) {
      return text.startsWith("[");
    }
    return done ? false : undefined;
  });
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

const rateLimitedResponse = async (
  request: Request,
  limit: number
): Promise<Response> => {
  const retryAfter = String(EDGE_RATE_LIMIT_PERIOD_SECONDS);
  const retryAt = Date.now() + EDGE_RATE_LIMIT_PERIOD_SECONDS * 1000;
  const headers = {
    ...PUBLIC_API_CORS_HEADERS,
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Retry-After": retryAfter,
    "X-Request-Id": crypto.randomUUID(),
  };
  if (isMcpPath(request)) {
    const body = await readJsonRpcBody(request);
    if (isNotification(body)) {
      // JSON-RPC never answers a notification; the status is the refusal.
      const { "Content-Type": _, ...bodyless } = headers;
      return new Response(null, { status: 429, headers: bodyless });
    }
    const id = jsonRpcId(body);
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        // JSON-RPC answers a request whose id cannot be read with null.
        id: id ?? null,
        error: {
          code: MCP_EDGE_RATE_LIMITED_CODE,
          message: "Too many requests",
          data: { retryAt },
        },
      }),
      { status: 429, headers }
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
        ...headers,
        "RateLimit-Limit": String(limit),
        "RateLimit-Remaining": "0",
        "RateLimit-Reset": retryAfter,
      },
    }
  );
};

const attestationFor = async (
  request: Request,
  secret: string,
  charge: EdgeRateLimitCharge = "owner"
): Promise<string | null> => {
  const authorization = request.headers.get("authorization");
  if (!(authorization && secret)) {
    return null;
  }
  const expiresAt = String(
    Math.floor(Date.now() / 1000) + EDGE_RATE_LIMIT_MAX_TTL_SECONDS
  );
  const signature = await hmacSha256Hex(
    secret,
    buildEdgeRateLimitSigningPayload({
      charge,
      credentialSha256: await sha256Hex(authorization),
      expiresAt,
    })
  );
  return `${expiresAt}.${signature}`;
};

const isKnownUser = (identity: EdgeIdentity): boolean =>
  identity.source !== "address";

const isTeakUser = (
  identity: EdgeIdentity
): identity is Extract<EdgeIdentity, { key: `user:${string}` }> =>
  identity.key.startsWith("user:");

export const applyEdgeRateLimit = async (
  request: Request,
  env: EdgeRateLimitEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: EdgeIdentityDeps = {}
): Promise<EdgeRateLimitOutcome> => {
  // Preflights carry no credential and are cached by browsers for a day.
  if (request.method === "OPTIONS") {
    return { attestation: null };
  }
  const chargeLookup = async (): Promise<
    "charged" | "refused" | "uncharged"
  > => {
    const gate = env.UNKNOWN_CREDENTIAL_LIMITER;
    if (!gate) {
      return "uncharged";
    }
    try {
      const { success } = await gate.limit({ key: addressKey(request) });
      return success ? "charged" : "refused";
    } catch {
      return "uncharged";
    }
  };
  const identity = await resolveEdgeIdentity(request, env, ctx, {
    ...deps,
    chargeLookup,
  });
  if (identity.source === "address" && identity.lookup === "refused") {
    return {
      response: await rateLimitedResponse(
        request,
        EDGE_UNKNOWN_CREDENTIAL_LIMIT
      ),
    };
  }
  const unknownCredential =
    !isKnownUser(identity) && request.headers.has("authorization");
  // An unknown credential this edge has charged (its lookup, or the
  // unknown-credential limiter below) is attested as such, so the backend skips
  // its shared invalid-credential bucket but still charges the owner's limit,
  // per tool call, if the credential turns out valid.
  if (identity.source === "address" && identity.lookup === "charged") {
    return {
      attestation: await attestationFor(
        request,
        env.FILES_SIGNING_SECRET,
        "unknown_credential"
      ),
    };
  }
  const limiter = unknownCredential
    ? env.UNKNOWN_CREDENTIAL_LIMITER
    : env.API_REQUEST_LIMITER;
  if (!limiter) {
    return { attestation: null };
  }

  let allowed: boolean;
  try {
    ({ success: allowed } = await limiter.limit({ key: identity.key }));
  } catch {
    return { attestation: null };
  }
  if (!allowed) {
    return {
      response: await rateLimitedResponse(
        request,
        unknownCredential
          ? EDGE_UNKNOWN_CREDENTIAL_LIMIT
          : EDGE_API_REQUEST_LIMIT
      ),
    };
  }

  if (!isKnownUser(identity)) {
    return {
      attestation: unknownCredential
        ? await attestationFor(
            request,
            env.FILES_SIGNING_SECRET,
            "unknown_credential"
          )
        : null,
    };
  }
  const charged = isTeakUser(identity) ? { identity } : {};
  if (isMcpPath(request) && (await mayBeJsonArrayBody(request))) {
    return { attestation: null, ...charged };
  }
  return {
    attestation: await attestationFor(request, env.FILES_SIGNING_SECRET),
    ...charged,
  };
};
