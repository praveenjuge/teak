import {
  type CallToolRequestParams,
  type CallToolResult,
  createMcpHandler,
  type Implementation,
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  Server,
  type Tool,
} from "@modelcontextprotocol/server";
import { TEAK_FILES_ORIGIN } from "@teak/shared/filesOrigins";
import {
  buildAppResourceContents,
  TEAK_APP_RESOURCE,
  TEAK_APP_RESOURCE_URI,
} from "@teak/shared/mcp/appResource";
import { TEAK_V1_TOOLS } from "@teak/shared/mcp/catalog";
import {
  MAX_MCP_JSON_RPC_BATCH,
  MCP_SERVER_INFO,
  MCP_SERVER_INSTRUCTIONS,
} from "@teak/shared/mcp/protocol";
import { isTeakV1Tool, runTeakV1Tool } from "@teak/shared/mcp/tools";
import {
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationCall,
  type PublicApiOperationId,
  type PublicApiOperationSpec,
  publicApiPath,
} from "@teak/shared/publicApiContract";
import { Data, Effect } from "effect";
import { Hono } from "hono";
import { fromPromise } from "../../boundary/entry";
import { handle } from "../../boundary/route";
import { API_PROXY_MAX_BODY_BYTES } from "../../edge/apiProxy";
import { jsonRpcRateLimited } from "../../edge/edgeRateLimit";
import { errorMessage } from "../../errors";
import type { Bindings, TeakConfig } from "../../services";
import { readText, settings } from "../../services/config";
import { edgeHandoffFor, handedOffCaller } from "../auth/edgeHandoff";
import { limitApiRequest, limitInvalidAuth } from "../auth/rateLimits";
import { authorizeV1, type V1Caller } from "../auth/v1Caller";
import type { Env } from "../env";
import { v1Operation } from "../reads/routes";
import {
  apiJson,
  protectedResourceUrl,
  requireResources,
  withMcpCors,
} from "./discovery";

// Teak's MCP server at `/mcp`: stateless, served by the MCP SDK's own
// `createMcpHandler` over its `Server`, which owns the protocol (2026-07-28
// per-request messages, the 2025 Streamable HTTP fallback, version
// negotiation, JSON-RPC, batches, notifications). The
// bearer (an API key or a Connect token for the MCP resource) is checked
// first, by the same `authorizeV1` as `/v1`, or taken from the edge proxy,
// which checked it already. Each tool call runs the public API operation its
// catalog entry names (`shared/mcp/tools.ts`) through `serveV1Operation`, the
// `/v1` routes' own reads and writes, so its answer is the API's. The
// caller's own, exact limit is charged once for a lone message, before it
// runs, which a burst meets as a 429 like the edge's; in a batch, each tool
// call is charged and refused on its own.
// The `mcp_tool_called` analytics event isn't sent here yet.

/** Operations answered on their own routes, never as a tool. */
const STANDALONE_OPERATIONS = new Set<PublicApiOperationId>([
  "disconnectOAuthConsent",
  "getApiDiscovery",
  "getHealth",
]);

/** What one MCP request's tool calls run as. */
interface McpCall {
  caller: V1Caller;
  /** Whether the request was charged already: a lone message is. */
  charged: boolean;
  env: Env;
  /** The request's origin, which the operations' URLs are built on. */
  origin: string;
  /** Runs an Effect with the request's services, for the SDK's callbacks. */
  run: <A, E>(effect: Effect.Effect<A, E, McpServices>) => Promise<A>;
}

/** What the MCP route's Effects run with. */
type McpServices = Bindings | TeakConfig;

/** Where card images in the view load from: `FILES_BASE`. */
const filesOrigin = (env: Env): string => {
  const base = readText(env, settings.filesBase);
  return base && URL.canParse(base) ? new URL(base).origin : TEAK_FILES_ORIGIN;
};

/** The card view (mcp-app/), which the build puts in the Worker's assets. */
// The directory, not index.html: asset routing redirects .html paths.
const CARD_VIEW_URL = "https://assets.local/mcp-app/";

// The resolved text only: a promise made in one request must not be awaited
// in another on Workers.
let cardViewHtml: string | undefined;

const readCardView = async (env: Env): Promise<string> => {
  if (cardViewHtml === undefined) {
    const response = await env.ASSETS.fetch(CARD_VIEW_URL);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("mcp_card_view_missing");
    }
    cardViewHtml = await response.text();
  }
  return cardViewHtml;
};

/** `executePublicApiOperation`: runs an operation for a tool, as the caller. */
const executeOperation = (
  { caller, charged, env, origin }: McpCall,
  call: PublicApiOperationCall
) =>
  Effect.gen(function* () {
    if (STANDALONE_OPERATIONS.has(call.operationId)) {
      return apiJson(404, { code: "NOT_FOUND", error: "Route not found" });
    }
    const spec = PUBLIC_API_OPERATIONS[
      call.operationId
    ] as PublicApiOperationSpec;
    const url = new URL(publicApiPath(call.operationId, call.params), origin);
    for (const [key, value] of Object.entries(call.query ?? {})) {
      if (Array.isArray(value)) {
        for (const entry of value) {
          url.searchParams.append(key, entry);
        }
      } else if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
    const limited = charged
      ? null
      : yield* fromPromise(() => limitApiRequest(env, caller));
    if (limited) {
      return apiJson(limited.status, limited.body, limited.headers);
    }
    return yield* v1Operation(caller, {
      body:
        spec.body === true && call.body !== undefined
          ? JSON.stringify(call.body)
          : "",
      idempotencyKey: new Headers(call.headers).get("Idempotency-Key"),
      method: spec.method,
      operationId: call.operationId,
      params: { ...(call.params ?? {}) },
      url: url.href,
    });
  });

/** A tool call failed; it answers as a tool error, not a protocol error. */
class ToolCallFailed extends Data.TaggedError("ToolCallFailed")<{
  cause: unknown;
}> {}

const TOOL_CALL_FAILED: CallToolResult = {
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
};

const callTool = (
  call: McpCall,
  { arguments: input, name }: CallToolRequestParams
): Promise<CallToolResult> => {
  // MCP treats an unknown tool as a protocol error, not a tool result.
  if (!isTeakV1Tool(name)) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `Unknown tool: ${name}`
    );
  }
  return call.run(
    Effect.tryPromise({
      try: () =>
        runTeakV1Tool(name, input ?? {}, (operation) =>
          call.run(executeOperation(call, operation))
        ) as Promise<CallToolResult>,
      catch: (cause) => new ToolCallFailed({ cause }),
    }).pipe(
      // One failed call answers as a tool error; the rest of a batch, and
      // the writes it already made, keep their own answers.
      Effect.catchTag("ToolCallFailed", ({ cause }) =>
        Effect.logError("[mcp] Tool call failed").pipe(
          Effect.annotateLogs({ error: errorMessage(cause), tool: name }),
          Effect.as(TOOL_CALL_FAILED)
        )
      ),
      Effect.withSpan(`mcp tool ${name}`)
    )
  );
};

/** A fresh server for one request, its tools running as `call.caller`. */
const createServer = (call: McpCall): Server => {
  const server = new Server(MCP_SERVER_INFO as unknown as Implementation, {
    capabilities: { resources: {}, tools: {} },
    instructions: MCP_SERVER_INSTRUCTIONS,
  });
  server.setRequestHandler("tools/list", () => ({
    tools: TEAK_V1_TOOLS as unknown as Tool[],
  }));
  server.setRequestHandler("tools/call", (request) =>
    callTool(call, request.params)
  );
  server.setRequestHandler("resources/list", () => ({
    resources: [TEAK_APP_RESOURCE],
  }));
  server.setRequestHandler("resources/templates/list", () => ({
    resourceTemplates: [],
  }));
  // The view's sandbox origin follows the server's public URL.
  server.setRequestHandler("resources/read", async ({ params: { uri } }) => {
    if (uri !== TEAK_APP_RESOURCE_URI) {
      throw new ResourceNotFoundError(uri);
    }
    return await buildAppResourceContents({
      filesOrigin: filesOrigin(call.env),
      html: await readCardView(call.env),
      mcpUrl: requireResources(call.env).mcp,
    });
  });
  return server;
};

/** The JSON-RPC body; undefined when it isn't JSON. */
const readMessages = (request: Request) =>
  Effect.tryPromise(() => request.clone().json() as Promise<unknown>).pipe(
    Effect.orElseSucceed(() => undefined)
  );

/** The MCP SDK's handler failed the request. */
class McpRequestFailed extends Data.TaggedError("McpRequestFailed")<{
  cause: unknown;
}> {}

/** `handleMcpV1Request`. */
export const mcpRequest = (env: Env, request: Request) =>
  Effect.gen(function* () {
    if (request.method === "OPTIONS") {
      return withMcpCors(new Response(null, { status: 204 }));
    }
    const handoff = edgeHandoffFor(request);
    const caller =
      handedOffCaller(handoff, "mcp") ??
      (yield* fromPromise(() => authorizeV1(env, request, "mcp")));
    if (!("teakUserId" in caller)) {
      // A credential that didn't check out spends the shared limit.
      const limited =
        caller.status === 401
          ? yield* fromPromise(() => limitInvalidAuth(env, handoff))
          : null;
      if (limited) {
        return withMcpCors(
          apiJson(limited.status, limited.body, limited.headers)
        );
      }
      const refused = withMcpCors(
        apiJson(caller.status, caller.body, caller.headers)
      );
      if (caller.status === 401) {
        // Tells the client where to sign in (RFC 9728).
        refused.headers.set(
          "WWW-Authenticate",
          `Bearer resource_metadata="${protectedResourceUrl(env, request.url)}"`
        );
      }
      return refused;
    }
    // Stateless: no stream to open with GET, no session to end with DELETE.
    if (request.method !== "POST") {
      return withMcpCors(
        apiJson(
          405,
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32_000, message: "Method not allowed" },
          },
          { Allow: "POST, OPTIONS" }
        )
      );
    }
    const body = yield* readMessages(request);
    const messages = Array.isArray(body) ? body.length : 1;
    if (messages > MAX_MCP_JSON_RPC_BATCH) {
      return withMcpCors(
        apiJson(400, {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32_600,
            message: `JSON-RPC batch exceeds ${MAX_MCP_JSON_RPC_BATCH} messages`,
          },
        })
      );
    }
    const batch = messages > 1;
    if (!batch) {
      const limited = yield* fromPromise(() => limitApiRequest(env, caller));
      if (limited) {
        return withMcpCors(
          jsonRpcRateLimited(
            body,
            limited.headers,
            limited.retryAt ?? Date.now()
          )
        );
      }
    }
    const services = yield* Effect.context<McpServices>();
    const call: McpCall = {
      caller,
      charged: !batch,
      env,
      origin: new URL(request.url).origin,
      run: Effect.runPromiseWith(services),
    };
    // Bearer tokens, not cookies, so any page may call it, as any client
    // may: no host or origin check, and every answer carries the MCP CORS
    // headers.
    const handler = createMcpHandler(() => createServer(call), {
      maxRequestBodySize: API_PROXY_MAX_BODY_BYTES,
      responseMode: "json",
    });
    return withMcpCors(
      yield* Effect.tryPromise({
        try: () => handler.fetch(request),
        catch: (cause) => new McpRequestFailed({ cause }),
      })
    );
  }).pipe(
    Effect.catchTag("McpRequestFailed", ({ cause }) =>
      Effect.logError("[mcp] Request failed").pipe(
        Effect.annotateLogs({ error: errorMessage(cause) }),
        Effect.as(
          withMcpCors(
            apiJson(500, {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32_603, message: "Internal server error" },
            })
          )
        )
      )
    )
  );

export const mcpRoutes = () => {
  const routes = new Hono<{ Bindings: Env }>();
  for (const path of ["/mcp", "/mcp/"]) {
    routes.on(
      ["GET", "POST", "DELETE", "OPTIONS"],
      path,
      handle<{ Bindings: Env }>((c) => mcpRequest(c.env, c.req.raw))
    );
  }
  return routes;
};
