import {
  APP_API_FUNCTIONS,
  APP_API_PATH_PREFIX,
  type AppApiFunctionName,
  appApiFunctionFor,
} from "@teak/convex/shared/appApiContract";
import { parseBearer } from "@teak/convex/shared/bearer";
import { matchPublicApiOperation } from "@teak/convex/shared/publicApiContract";
import type { EdgeIdentity } from "./edgeIdentity";
import { isMcpPathname } from "./mcpEdge";

// Shadow reads: for the one account named in TEAK_API_SHADOW_TEAK_USER_ID
// and TEAK_API_SHADOW_WORKOS_USER_ID, the edge proxy also hands each read it
// forwarded to Convex, with Convex's answer, to teak-api, which runs the same
// read and records any difference (apps/api-worker/src/shadow). The client's
// answer is Convex's, unchanged and never waited on: the hand-off runs after
// it, in waitUntil. Each of the account's writes is noted too, so teak-api
// knows when its copy of the account is behind.

/** teak-api's `ShadowReads` entrypoint, over a service binding. */
export interface ShadowReadsService {
  noteWrite: (input: { at: number; teakUserId: string }) => Promise<void>;
  shadowRead: (input: ShadowReadInput) => Promise<void>;
}

export interface ShadowReadInput {
  /** When the edge got Convex's answer. */
  at: number;
  /** The request's AuthKit session or API credential, as sent. */
  authorization: string | null;
  /** A POST read's JSON body (an app query's arguments). */
  body: string | null;
  /** Convex's answer; `body` is null when it is too large to compare. */
  convex: { body: string | null; status: number };
  method: string;
  /** The upstream path (`/v1/cards`, `/app/cards/getCards`) and query. */
  path: string;
  search: string;
  teakUserId: string;
}

export interface ShadowReadsEnv {
  TEAK_API?: ShadowReadsService;
  TEAK_API_SHADOW_TEAK_USER_ID?: string;
  TEAK_API_SHADOW_WORKOS_USER_ID?: string;
}

/** Answers larger than this aren't compared, only recorded as skipped. */
export const SHADOW_MAX_ANSWER_BYTES = 2_000_000;

export type ShadowRequestKind = "read" | "write" | null;

/**
 * App actions that change nothing the account's reads return: signed links,
 * lists from WorkOS, and search rankings, which only fill a cache the same
 * search reads next. They are neither compared nor writes.
 */
const SHADOW_NEUTRAL_ACTIONS = new Set<AppApiFunctionName>([
  "billing:createCheckoutLink",
  "billing:createCustomerPortal",
  "cards:refreshCardMediaUrl",
  "dataExport:getExportDownloadUrl",
  "importUpload:getImportReportUrl",
  "search/relevanceActions:requestRelevanceScores",
  "search/semanticActions:requestSemanticResults",
  "securitySessions:listAuthkitSessions",
]);

/**
 * What a request is to the shadow: a read teak-api can run, a write that
 * puts its copy of the account behind, or neither (discovery, health).
 */
export const shadowRequestKind = (
  method: string,
  upstreamPath: string
): ShadowRequestKind => {
  if (upstreamPath.startsWith(APP_API_PATH_PREFIX)) {
    const fn = appApiFunctionFor(upstreamPath);
    if (!fn || method !== "POST") {
      return null;
    }
    if (APP_API_FUNCTIONS[fn.name] === "query") {
      return "read";
    }
    return SHADOW_NEUTRAL_ACTIONS.has(fn.name) ? null : "write";
  }
  if (isMcpPathname(upstreamPath)) {
    // Every POST counts, handshakes and read-only tools included: telling
    // them apart means parsing the JSON-RPC body. A false write only holds
    // the copy behind (reads compare `stale`) until the next copy.
    return method === "POST" ? "write" : null;
  }
  const match = matchPublicApiOperation(method, upstreamPath);
  if (!match) {
    return null;
  }
  if (method !== "GET") {
    return "write";
  }
  return match.operationId === "getHealth" ||
    match.operationId === "getApiDiscovery"
    ? null
    : "read";
};

/** The `sub` of a JWT's payload, unverified: it only picks the account. */
const jwtSubject = (token: string): string | null => {
  const payload = token.split(".")[1];
  if (!payload) {
    return null;
  }
  try {
    const json = atob(payload.replace(/-/gu, "+").replace(/_/gu, "/"));
    const { sub } = JSON.parse(json) as { sub?: unknown };
    return typeof sub === "string" ? sub : null;
  } catch {
    return null;
  }
};

/**
 * Whether a request is the shadowed account's. The edge's own identity (an
 * API key or OAuth token it resolved, as for rate limits) is trusted. An app
 * request's AuthKit session isn't checked at the edge, so its token's
 * unverified `sub` only picks the account: teak-api verifies the token
 * before it reads anything, and records nothing for one it refuses. `/v1`
 * and MCP requests are never picked by an unverified token, since teak-api
 * runs them as the account the edge names.
 */
export const isShadowAccount = (
  env: ShadowReadsEnv,
  request: Request,
  upstreamPath: string,
  identity: EdgeIdentity | undefined
): boolean => {
  const teakUserId = env.TEAK_API_SHADOW_TEAK_USER_ID;
  const workosUserId = env.TEAK_API_SHADOW_WORKOS_USER_ID;
  if (!(env.TEAK_API && teakUserId && workosUserId)) {
    return false;
  }
  if (
    identity?.key === `user:${teakUserId}` ||
    identity?.key === `workos:${workosUserId}`
  ) {
    return true;
  }
  if (!upstreamPath.startsWith(APP_API_PATH_PREFIX)) {
    return false;
  }
  const token = parseBearer(request.headers.get("authorization"));
  return token !== null && jwtSubject(token) === workosUserId;
};

const readCapped = async (
  body: ReadableStream<Uint8Array>
): Promise<string | null> => {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > SHADOW_MAX_ANSWER_BYTES) {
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
  return new TextDecoder().decode(bytes);
};

export interface ShadowPlan {
  /** Hands Convex's answer to teak-api; resolves once teak-api has it. */
  afterAnswer: (upstream: Response) => Response;
}

/**
 * The shadow's part in one proxied request, or null when there is none. For
 * a read, `afterAnswer` splits Convex's answer: the client reads one copy as
 * it streams, and teak-api gets the other once it is whole.
 */
export const planShadow = (
  env: ShadowReadsEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
  request: Request,
  upstreamPath: string,
  identity: EdgeIdentity | undefined
): ShadowPlan | null => {
  const service = env.TEAK_API;
  const teakUserId = env.TEAK_API_SHADOW_TEAK_USER_ID;
  if (!(service && teakUserId)) {
    return null;
  }
  const kind = shadowRequestKind(request.method, upstreamPath);
  if (!(kind && isShadowAccount(env, request, upstreamPath, identity))) {
    return null;
  }
  const report = (work: () => Promise<void>) =>
    ctx.waitUntil(
      work().catch((error: unknown) => {
        console.warn("[shadow] hand-off failed", {
          path: upstreamPath,
          error: error instanceof Error ? error.message : String(error),
        });
      })
    );

  if (kind === "write") {
    return {
      afterAnswer: (upstream) => {
        // A write Convex refused changed nothing (and may carry a token the
        // edge couldn't verify), so only an accepted one is noted.
        if (upstream.ok) {
          report(() => service.noteWrite({ at: Date.now(), teakUserId }));
        }
        return upstream;
      },
    };
  }

  // A read's body (an app query's arguments) is small and already buffered
  // or declared; the clone is read only after the client has its answer.
  const requestCopy = request.method === "POST" ? request.clone() : null;
  return {
    afterAnswer: (upstream) => {
      if (!upstream.body) {
        return upstream;
      }
      const [forClient, forShadow] = upstream.body.tee();
      const at = Date.now();
      report(async () => {
        const [answer, body] = await Promise.all([
          readCapped(forShadow),
          requestCopy ? requestCopy.text() : Promise.resolve(null),
        ]);
        const url = new URL(request.url);
        await service.shadowRead({
          at,
          authorization: request.headers.get("authorization"),
          body,
          // Too large: teak-api records the read as skipped.
          convex: { body: answer, status: upstream.status },
          method: request.method,
          path: upstreamPath,
          search: url.search,
          teakUserId,
        });
      });
      return new Response(forClient, upstream);
    },
  };
};
