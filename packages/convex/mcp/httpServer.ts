import { type ActionCtx, env, httpAction } from "../_generated/server";
import { readWorkosResources } from "../env";
import { authorizeMcpRequest } from "../publicApi/http/auth";
import {
  buildProtectedResourceMetadata,
  DISCOVERY_CACHE_CONTROL,
  getProtectedResourceUrl,
  withPublicApiGatewayHeaders,
} from "../publicApi/http/meta";
import {
  type AuthorizedCaller,
  executePublicApiOperation,
} from "../publicApi/http/router";
import { json } from "../publicApi/http/shared";
import { TEAK_FILES_ORIGINS } from "../shared/filesOrigins";
import { TEAK_APP_HTML } from "../shared/mcp/appHtml.generated";
import {
  buildAppResourceContents,
  TEAK_APP_RESOURCE_URI,
} from "../shared/mcp/appResource";
import {
  answerProtocolMessage,
  jsonRpcError,
  jsonRpcResponse,
  MAX_MCP_JSON_RPC_BATCH,
  MCP_CORS_HEADERS,
} from "../shared/mcp/protocol";
import { isTeakV1Tool } from "../shared/mcp/tools";
import { withBackendTelemetryScope } from "../telemetry/posthog";
import { callTeakV1Tool } from "./tools";

type JsonObject = Record<string, unknown>;

const withMcpCors = (response: Response): Response => {
  const withGatewayHeaders = withPublicApiGatewayHeaders(response);
  const headers = new Headers(withGatewayHeaders.headers);
  for (const [key, value] of Object.entries(MCP_CORS_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(withGatewayHeaders.body, {
    status: withGatewayHeaders.status,
    statusText: withGatewayHeaders.statusText,
    headers,
  });
};

const withAuthChallenge = (
  response: Response,
  requestUrl: string
): Response => {
  const challenged = withMcpCors(response);
  const headers = new Headers(challenged.headers);
  headers.set(
    "WWW-Authenticate",
    `Bearer resource_metadata="${getProtectedResourceUrl(requestUrl)}"`
  );
  return new Response(challenged.body, {
    status: challenged.status,
    statusText: challenged.statusText,
    headers,
  });
};

const corsPreflight = (): Response =>
  withMcpCors(new Response(null, { status: 204 }));

const metadataResponse = (): Response =>
  withMcpCors(
    json(200, buildProtectedResourceMetadata(), {
      "Cache-Control": DISCOVERY_CACHE_CONTROL,
    })
  );

export const handleOauthProtectedResourceV1Request = (
  request: Request
): Response => {
  if (request.method === "OPTIONS") {
    return corsPreflight();
  }
  return metadataResponse();
};

export const oauthProtectedResourceV1 = httpAction(async (_ctx, request) =>
  handleOauthProtectedResourceV1Request(request)
);

const readFilesOrigin = (): string => {
  try {
    return new URL(env.FILES_BASE ?? "").origin;
  } catch {
    return TEAK_FILES_ORIGINS.production;
  }
};

const readAppResource = async (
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
      filesOrigin: readFilesOrigin(),
      html: TEAK_APP_HTML,
      mcpUrl: readWorkosResources().mcp,
    })
  );
};

const PARSE_ERROR = Symbol("parse error");

const parseJsonRpcBody = async (request: Request): Promise<unknown> => {
  try {
    return await request.json();
  } catch {
    return PARSE_ERROR;
  }
};

const isJsonRpcId = (id: unknown): id is number | string =>
  typeof id === "string" || (typeof id === "number" && Number.isFinite(id));

const handleJsonRpcMessage = async (
  ctx: ActionCtx,
  request: Request,
  authorized: AuthorizedCaller | undefined,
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

  if (rpc.method === "resources/read") {
    return readAppResource(rpc.id as number | string, rpc.params);
  }

  if (rpc.method === "tools/call") {
    const params = rpc.params as
      | { arguments?: unknown; name?: unknown }
      | null
      | undefined;
    if (!(params && typeof params.name === "string")) {
      return jsonRpcError(rpc.id, -32_602, "Invalid params");
    }
    // MCP treats an unknown tool as a protocol error, not a tool result.
    if (!isTeakV1Tool(params.name)) {
      return jsonRpcError(rpc.id, -32_602, `Unknown tool: ${params.name}`);
    }

    try {
      const result = await callTeakV1Tool(
        params.name,
        params.arguments ?? {},
        request,
        (call) =>
          executePublicApiOperation(ctx, call, {
            authorized,
            origin: new URL(request.url).origin,
            resource: "mcp",
          }),
        authorized?.validated.userId
      );
      return jsonRpcResponse(rpc.id, result);
    } catch (error) {
      // One failed call answers as a tool error; the rest of a batch, and the
      // writes it already made, keep their own answers.
      console.error("[mcp] Tool call failed", {
        error: error instanceof Error ? error.message : String(error),
        tool: params.name,
      });
      return jsonRpcResponse(rpc.id, {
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
  }

  return jsonRpcError(rpc.id, -32_601, "Method not found");
};

const handleMcpPost = async (
  ctx: ActionCtx,
  request: Request,
  authorized: AuthorizedCaller
): Promise<Response> => {
  const accept = request.headers.get("accept") ?? "*/*";
  if (
    !(
      accept.includes("application/json") ||
      accept.includes("text/event-stream") ||
      accept.includes("*/*")
    )
  ) {
    return json(406, jsonRpcError(null, -32_000, "Not Acceptable"));
  }

  if (!request.headers.get("content-type")?.includes("application/json")) {
    return json(415, jsonRpcError(null, -32_000, "Unsupported Media Type"));
  }

  const body = await parseJsonRpcBody(request);
  // Streamable HTTP answers a body it can't accept with an HTTP error status.
  if (body === PARSE_ERROR) {
    return json(400, jsonRpcError(null, -32_700, "Parse error"));
  }
  if (Array.isArray(body) && body.length > MAX_MCP_JSON_RPC_BATCH) {
    return json(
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
    return json(400, jsonRpcError(null, -32_600, "Invalid Request"));
  }

  // Each message is answered on its own. A tool call over the account's rate
  // limit is refused by the API like any other, so a card's own limit (say,
  // refreshing it twice in a minute) doesn't fail the calls after it.
  const messages = Array.isArray(body) ? body : [body];
  // A single message runs as the user the gate just checked. In a batch each
  // tool call checks the credential again, so revoking a key part-way
  // through stops the calls after it.
  const caller = messages.length === 1 ? authorized : undefined;
  const responses: JsonObject[] = [];
  for (const message of messages) {
    const response = await handleJsonRpcMessage(ctx, request, caller, message);
    if (response) {
      responses.push(response);
    }
  }

  // Only notifications or responses, single or batched, get no body.
  if (responses.length === 0) {
    return new Response(null, { status: 202 });
  }

  return json(200, Array.isArray(body) ? responses : responses[0]);
};

// The request's bearer is checked once, here; its tool calls run as the user
// this returns instead of checking it again each.
const authorizeMcpBearer = async (
  ctx: ActionCtx,
  request: Request
): Promise<{ error: Response } | AuthorizedCaller> => {
  const auth = await authorizeMcpRequest(ctx, request);
  if ("error" in auth) {
    return {
      error:
        auth.error.status === 401
          ? withAuthChallenge(auth.error, request.url)
          : withMcpCors(auth.error),
    };
  }
  return auth;
};

export const handleMcpV1Request = async (
  ctx: ActionCtx,
  request: Request
): Promise<Response> => {
  if (request.method === "OPTIONS") {
    return corsPreflight();
  }

  const authorized = await authorizeMcpBearer(ctx, request);
  if ("error" in authorized) {
    return authorized.error;
  }

  if (request.method !== "POST") {
    return withMcpCors(
      json(405, jsonRpcError(null, -32_000, "Method not allowed"), {
        Allow: "POST, OPTIONS",
      })
    );
  }

  try {
    // One PostHog flush for the whole request instead of one per tool call.
    return withMcpCors(
      await withBackendTelemetryScope({}, () =>
        handleMcpPost(ctx, request, authorized)
      )
    );
  } catch {
    return withMcpCors(
      json(500, {
        code: "INTERNAL_ERROR",
        error: "Failed to handle MCP request",
      })
    );
  }
};

export const mcpV1 = httpAction(handleMcpV1Request);
