import { TEAK_FILES_ORIGINS } from "@teak/convex/shared/filesOrigins";
import { TEAK_APP_HTML } from "@teak/convex/shared/mcp/appHtml.generated";
import {
  buildAppResourceContents,
  TEAK_APP_RESOURCE_URI,
} from "@teak/convex/shared/mcp/appResource";
import {
  answerProtocolMessage,
  jsonRpcError,
  jsonRpcResponse,
  MAX_MCP_JSON_RPC_BATCH,
} from "@teak/convex/shared/mcp/protocol";
import { isTeakV1Tool, runTeakV1Tool } from "@teak/convex/shared/mcp/tools";
import {
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationCall,
  type PublicApiOperationId,
  type PublicApiOperationSpec,
  publicApiPath,
} from "@teak/convex/shared/publicApiContract";
import { Hono } from "hono";
import { limitApiRequest, limitInvalidAuth } from "../auth/rateLimits";
import { authorizeV1, type V1Caller } from "../auth/v1Caller";
import type { Env } from "../env";
import { serveV1Operation } from "../reads/routes";
import {
  apiJson,
  protectedResourceUrl,
  requireResources,
  withMcpCors,
} from "./discovery";

// Teak's MCP server on teak-api: `mcp/httpServer.ts`, as Convex serves it at
// `/mcp`, Streamable HTTP without sessions or streams. The bearer (an API
// key or a Connect token for the MCP resource) is checked once, through the
// same `authorizeV1` as `/v1`; a lone message's tool call runs as that
// caller, and each tool call in a batch checks the credential again, so a
// key revoked part-way stops the calls after it. A tool call runs the public
// API operation its catalog entry names (`shared/mcp/tools.ts`) through
// `serveV1Operation`, the `/v1` routes' own reads and writes, so its answer
// is the API's. Protocol messages answer from `shared/mcp/protocol.ts`, as
// on Convex and at the edge. Convex's `mcp_tool_called` events aren't sent
// here yet.

type JsonObject = Record<string, unknown>;

/** Operations Convex's router answers on their own routes, never for a tool. */
const STANDALONE_OPERATIONS = new Set<PublicApiOperationId>([
  "disconnectOAuthConsent",
  "getApiDiscovery",
  "getHealth",
]);

const isJsonRpcId = (id: unknown): id is number | string =>
  typeof id === "string" || (typeof id === "number" && Number.isFinite(id));

const PARSE_ERROR = Symbol("parse error");

/** Where card images in the view load from: the files Worker. */
const filesOrigin = (env: Env): string => {
  try {
    return new URL(env.FILES_BASE ?? "").origin;
  } catch {
    return TEAK_FILES_ORIGINS.production;
  }
};

const readAppResource = async (
  env: Env,
  id: number | string,
  params: unknown
): Promise<JsonObject> => {
  const uri = (params as { uri?: unknown } | null | undefined)?.uri;
  if (typeof uri !== "string") {
    return jsonRpcError(id, -32_602, "Invalid params: uri is required");
  }
  if (uri !== TEAK_APP_RESOURCE_URI) {
    return jsonRpcError(id, -32_002, `Resource not found: ${uri}`);
  }
  return jsonRpcResponse(
    id,
    await buildAppResourceContents({
      filesOrigin: filesOrigin(env),
      html: TEAK_APP_HTML,
      mcpUrl: requireResources(env).mcp,
    })
  );
};

/** The answer to a refused credential, as a tool call sees it. */
const refusalResponse = (refused: {
  body: unknown;
  headers: Record<string, string>;
  status: number;
}) => apiJson(refused.status, refused.body, refused.headers);

/**
 * `executePublicApiOperation`: runs an operation for a tool, as `caller`, or
 * as whoever the call's own credential names when the request had several
 * messages.
 */
const executeOperation = async (
  env: Env,
  request: Request,
  caller: V1Caller | undefined,
  call: PublicApiOperationCall
): Promise<Response> => {
  if (STANDALONE_OPERATIONS.has(call.operationId)) {
    return apiJson(404, { code: "NOT_FOUND", error: "Route not found" });
  }
  const spec = PUBLIC_API_OPERATIONS[
    call.operationId
  ] as PublicApiOperationSpec;
  const url = new URL(
    publicApiPath(call.operationId, call.params),
    new URL(request.url).origin
  );
  for (const [key, value] of Object.entries(call.query ?? {})) {
    if (Array.isArray(value)) {
      for (const entry of value) {
        url.searchParams.append(key, entry);
      }
    } else if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }
  const headers = new Headers(call.headers);
  let authorized = caller;
  // Each tool call is charged to its caller's own limit (`chargeEachCall`):
  // a lone message's unless the edge charged its request, a batch's always.
  let charged = request;
  if (!authorized) {
    charged = new Request(url, { headers, method: spec.method });
    const resolved = await authorizeV1(env, charged, "mcp");
    if (!("teakUserId" in resolved)) {
      return refusalResponse(
        (resolved.status === 401
          ? await limitInvalidAuth(env, charged)
          : null) ?? resolved
      );
    }
    authorized = resolved;
  }
  const limited = await limitApiRequest(env, charged, authorized);
  if (limited) {
    return refusalResponse(limited);
  }
  return await serveV1Operation(env, authorized, {
    body:
      spec.body === true && call.body !== undefined
        ? JSON.stringify(call.body)
        : "",
    idempotencyKey: headers.get("Idempotency-Key"),
    method: spec.method,
    operationId: call.operationId,
    params: { ...(call.params ?? {}) },
    shadow: false,
    url: url.href,
  });
};

const callTool = async (
  env: Env,
  request: Request,
  caller: V1Caller | undefined,
  id: number | string,
  params: unknown
): Promise<JsonObject> => {
  const named = params as { arguments?: unknown; name?: unknown } | null;
  if (!(named && typeof named.name === "string")) {
    return jsonRpcError(id, -32_602, "Invalid params");
  }
  // MCP treats an unknown tool as a protocol error, not a tool result.
  if (!isTeakV1Tool(named.name)) {
    return jsonRpcError(id, -32_602, `Unknown tool: ${named.name}`);
  }
  try {
    return jsonRpcResponse(
      id,
      await runTeakV1Tool(named.name, named.arguments ?? {}, request, (call) =>
        executeOperation(env, request, caller, call)
      )
    );
  } catch (error) {
    // One failed call answers as a tool error; the rest of a batch, and the
    // writes it already made, keep their own answers.
    console.error("[mcp] Tool call failed", {
      error: error instanceof Error ? error.message : String(error),
      tool: named.name,
    });
    return jsonRpcResponse(id, {
      content: [
        {
          type: "text",
          text: "INTERNAL_ERROR: Teak couldn't finish this call. Try again.",
        },
      ],
      isError: true,
      structuredContent: {
        code: "INTERNAL_ERROR",
        error: "Teak couldn't finish this call. Try again.",
        status: 500,
      },
    });
  }
};

const handleMessage = async (
  env: Env,
  request: Request,
  caller: V1Caller | undefined,
  message: unknown
): Promise<JsonObject | null> => {
  if (!(message && typeof message === "object" && !Array.isArray(message))) {
    return jsonRpcError(null, -32_600, "Invalid Request");
  }
  const rpc = message as {
    id?: unknown;
    jsonrpc?: string;
    method?: string;
    params?: unknown;
  };
  // A message without an id is a notification, whatever its method: it never
  // gets a reply. One with an id that isn't a string or number can't be
  // answered by it.
  const hasId = "id" in rpc;
  if (hasId && !isJsonRpcId(rpc.id)) {
    return jsonRpcError(
      null,
      -32_600,
      "Invalid Request: id must be a string or number"
    );
  }
  if (rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") {
    return jsonRpcError(rpc.id, -32_600, "Invalid Request");
  }
  const answered = answerProtocolMessage(rpc);
  if (answered.kind === "reply") {
    return answered.reply;
  }
  if (answered.kind === "noReply" || !hasId) {
    return null;
  }
  const id = rpc.id as number | string;
  if (rpc.method === "resources/read") {
    return await readAppResource(env, id, rpc.params);
  }
  if (rpc.method === "tools/call") {
    return await callTool(env, request, caller, id, rpc.params);
  }
  return jsonRpcError(id, -32_601, "Method not found");
};

const handlePost = async (
  env: Env,
  request: Request,
  caller: V1Caller
): Promise<Response> => {
  const accept = request.headers.get("accept") ?? "*/*";
  if (
    !(
      accept.includes("application/json") ||
      accept.includes("text/event-stream") ||
      accept.includes("*/*")
    )
  ) {
    return apiJson(406, jsonRpcError(null, -32_000, "Not Acceptable"));
  }
  if (!request.headers.get("content-type")?.includes("application/json")) {
    return apiJson(415, jsonRpcError(null, -32_000, "Unsupported Media Type"));
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = PARSE_ERROR;
  }
  // Streamable HTTP answers a body it can't accept with an HTTP error status.
  if (body === PARSE_ERROR) {
    return apiJson(400, jsonRpcError(null, -32_700, "Parse error"));
  }
  if (Array.isArray(body) && body.length > MAX_MCP_JSON_RPC_BATCH) {
    return apiJson(
      400,
      jsonRpcError(
        null,
        -32_600,
        `JSON-RPC batch exceeds ${MAX_MCP_JSON_RPC_BATCH} messages`
      )
    );
  }
  // JSON-RPC answers an empty batch with one Invalid Request error.
  if (Array.isArray(body) && body.length === 0) {
    return apiJson(400, jsonRpcError(null, -32_600, "Invalid Request"));
  }
  const messages = Array.isArray(body) ? body : [body];
  const runAs = messages.length === 1 ? caller : undefined;
  const responses: JsonObject[] = [];
  for (const message of messages) {
    const response = await handleMessage(env, request, runAs, message);
    if (response) {
      responses.push(response);
    }
  }
  // Only notifications or responses, single or batched, get no body.
  if (responses.length === 0) {
    return new Response(null, { status: 202 });
  }
  return apiJson(200, Array.isArray(body) ? responses : responses[0]);
};

/** `handleMcpV1Request`. */
export const handleMcpRequest = async (
  env: Env,
  request: Request
): Promise<Response> => {
  if (request.method === "OPTIONS") {
    return withMcpCors(new Response(null, { status: 204 }));
  }
  const caller = await authorizeV1(env, request, "mcp");
  if (!("teakUserId" in caller)) {
    // A credential that didn't check out spends the shared limit.
    const limited =
      caller.status === 401 ? await limitInvalidAuth(env, request) : null;
    if (limited) {
      return withMcpCors(refusalResponse(limited));
    }
    const refused = withMcpCors(refusalResponse(caller));
    if (caller.status === 401) {
      // Tells the client where to sign in (RFC 9728).
      refused.headers.set(
        "WWW-Authenticate",
        `Bearer resource_metadata="${protectedResourceUrl(env, request.url)}"`
      );
    }
    return refused;
  }
  if (request.method !== "POST") {
    return withMcpCors(
      apiJson(405, jsonRpcError(null, -32_000, "Method not allowed"), {
        Allow: "POST, OPTIONS",
      })
    );
  }
  try {
    return withMcpCors(await handlePost(env, request, caller));
  } catch {
    return withMcpCors(
      apiJson(500, {
        code: "INTERNAL_ERROR",
        error: "Failed to handle MCP request",
      })
    );
  }
};

export const mcpRoutes = () => {
  const routes = new Hono<{ Bindings: Env }>();
  for (const path of ["/mcp", "/mcp/"]) {
    routes.on(["GET", "POST", "DELETE", "OPTIONS"], path, (c) =>
      handleMcpRequest(c.env, c.req.raw)
    );
  }
  return routes;
};
