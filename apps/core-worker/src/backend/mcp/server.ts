import { TEAK_V1_TOOLS } from "@teak/api/mcp/catalog";
import { isTeakV1Tool, runTeakV1Tool } from "@teak/api/mcp/tools";
import { TEAK_FILES_ORIGIN } from "@teak/shared/filesOrigins";
import {
  buildAppResourceContents,
  TEAK_APP_RESOURCE,
} from "@teak/shared/mcp/appResource";
import {
  MAX_MCP_JSON_RPC_BATCH,
  MCP_SERVER_INFO,
  MCP_SERVER_INSTRUCTIONS,
} from "@teak/shared/mcp/protocol";
import {
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationCall,
  type PublicApiOperationId,
  type PublicApiOperationSpec,
  publicApiPath,
} from "@teak/shared/publicApiContract";
import { Cause, type Context, Effect, Layer, Schema } from "effect";
import { McpSchema, McpServer } from "effect/ai";
import { Hono } from "hono";
import { handle } from "../../boundary/route";
import { API_PROXY_MAX_BODY_BYTES } from "../../edge/apiProxy";
import { jsonRpcRateLimited } from "../../edge/edgeRateLimit";
import { errorMessage } from "../../errors";
import type { Bindings, TeakConfig } from "../../services";
import { readText, settings } from "../../services/config";
import { edgeHandoffFor, handedOffCaller } from "../auth/edgeHandoff";
import { apiRequestLimit, invalidAuthLimit } from "../auth/rateLimits";
import { authorizedCaller, type V1Caller } from "../auth/v1Caller";
import type { Env } from "../env";
import { v1Operation } from "../reads/v1/operation";
import {
  apiJson,
  protectedResourceUrl,
  requireResources,
  withMcpCors,
} from "./discovery";
import { skillRegistrations } from "./skills";
import { serveMcpMessages } from "./transport";

// Teak's MCP server at `/mcp`: stateless, served by Effect's `McpServer`
// (effect/ai), which owns the protocol (2026-07-28 per-request messages and
// the 2025 Streamable HTTP revisions, version negotiation, JSON-RPC). A fresh
// server runs inside each request (`transport.ts`), which also gives older,
// sessionful clients a session that lives for that one request. The bearer
// (an API key or a Connect token for the MCP resource) is checked first, by
// the same `authorizedCaller` as `/v1`, or taken from the edge proxy, which
// checked it already. Each tool call runs the public API operation its
// catalog entry names (`@teak/api/mcp/tools`) through `v1Operation`, the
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
  /** The request's services, which tool calls run with. */
  services: Context.Context<Bindings | TeakConfig>;
}

/** Where card images in the view load from: `FILES_BASE`. */
const filesOrigin = (env: Env): string => {
  const base = readText(env, settings.filesBase);
  return base && URL.canParse(base) ? new URL(base).origin : TEAK_FILES_ORIGIN;
};

/** The card view (mcp-app/), which the build puts in the Worker's assets. */
// The directory, not index.html: asset routing redirects .html paths.
const CARD_VIEW_URL = "https://assets.local/mcp-app/";

/** The card view could not be read from the Worker's assets. */
class CardViewMissing extends Schema.TaggedError<CardViewMissing>()(
  "CardViewMissing",
  {
    cause: Schema.optional(Schema.Defect()),
    status: Schema.optional(Schema.Number),
  }
) {}

// The resolved text only: a promise made in one request must not be awaited
// in another on Workers.
let cardViewHtml: string | undefined;

const readCardView = Effect.fn("mcp.readCardView")(function* (env: Env) {
  if (cardViewHtml === undefined) {
    const response = yield* Effect.tryPromise({
      try: () => env.ASSETS.fetch(CARD_VIEW_URL),
      catch: (cause) => new CardViewMissing({ cause }),
    });
    if (!response.ok) {
      yield* Effect.promise(async () => await response.body?.cancel());
      return yield* new CardViewMissing({ status: response.status });
    }
    cardViewHtml = yield* Effect.promise(() => response.text());
  }
  return cardViewHtml;
});

/** `executePublicApiOperation`: runs an operation for a tool, as the caller. */
const executeOperation = (
  { caller, charged, origin }: McpCall,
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
      : yield* apiRequestLimit(caller).pipe(Effect.orDie);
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

const TOOL_CALL_FAILED = {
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
} as const;

/** One tool call; any failure answers as a tool error, not a protocol one. */
const callTool = (
  call: McpCall,
  name: string,
  input: Readonly<Record<string, unknown>>
) =>
  // MCP treats an unknown tool as a protocol error, not a tool result.
  isTeakV1Tool(name)
    ? runTeakV1Tool(name, input, (operation) =>
        executeOperation(call, operation)
      ).pipe(
        Effect.map((result) => result as unknown as McpSchema.CallToolResult),
        // One failed call answers as a tool error; the rest of a batch, and
        // the writes it already made, keep their own answers.
        Effect.catchCause((cause) =>
          Effect.logError("[mcp] Tool call failed").pipe(
            Effect.annotateLogs({
              error: errorMessage(Cause.squash(cause)),
              tool: name,
            }),
            Effect.as(TOOL_CALL_FAILED as unknown as McpSchema.CallToolResult)
          )
        ),
        Effect.withSpan(`mcp tool ${name}`)
      )
    : Effect.fail(new Cause.NoSuchElementError(`Unknown tool: ${name}`));

// Destructive tools take `confirm: true`. A client that can ask its person
// (the 2026-07-28 revision, with form elicitation) sees `confirm` as
// optional; a call without it answers `input_required` with a yes/no form,
// and the client's next call carries the answer. Every other client still
// has to pass `confirm: true` itself.

/** The confirmation form's key in `inputRequests` / `inputResponses`. */
const CONFIRM_INPUT = "confirm";

interface ListedTool {
  readonly annotations?: { readonly title?: string };
  readonly description?: string;
  readonly inputSchema: {
    readonly properties?: Readonly<Record<string, unknown>>;
    readonly required?: readonly string[];
  };
  readonly name: string;
}

const LISTED_TOOLS = TEAK_V1_TOOLS as unknown as readonly ListedTool[];

/** The tools that take `confirm`, by name. */
const CONFIRMED_TOOLS: ReadonlyMap<string, ListedTool> = new Map(
  LISTED_TOOLS.filter(
    (tool) => tool.inputSchema.properties?.confirm !== undefined
  ).map((tool) => [tool.name, tool])
);

/** Whether this request's client can be asked to confirm. */
const canAskToConfirm = Effect.map(
  Effect.serviceOption(McpSchema.McpRequestContext),
  (context) =>
    context._tag === "Some" &&
    context.value.protocolVersion === "2026-07-28" &&
    context.value.clientCapabilities.elicitation !== undefined
);

/** The tool list, with `confirm` optional for a client that can be asked. */
const listTools = Effect.map(
  canAskToConfirm,
  (askable) =>
    (askable
      ? LISTED_TOOLS.map((tool) =>
          CONFIRMED_TOOLS.has(tool.name)
            ? {
                ...tool,
                description: `${tool.description ?? ""} Without \`confirm\`, Teak asks the person to confirm first.`,
                inputSchema: {
                  ...tool.inputSchema,
                  required: (tool.inputSchema.required ?? []).filter(
                    (key) => key !== "confirm"
                  ),
                },
              }
            : tool
        )
      : LISTED_TOOLS) as unknown as McpSchema.Tool[]
);

/** Whether a call to `name` with `input` still needs a yes from the person. */
const needsConfirmation = (
  name: string,
  input: Readonly<Record<string, unknown>>
) =>
  CONFIRMED_TOOLS.has(name) &&
  input.confirm !== true &&
  (name !== "teak_v1_bulk_cards" || input.operation === "delete");

const confirmationMessage = (
  name: string,
  input: Readonly<Record<string, unknown>>
) => {
  const tool = CONFIRMED_TOOLS.get(name);
  const items = Array.isArray(input.items) ? input.items.length : 0;
  return name === "teak_v1_bulk_cards"
    ? `Move ${items} ${items === 1 ? "card" : "cards"} to Trash?`
    : `${tool?.annotations?.title ?? name}?`;
};

const CONFIRMATION_DECLINED = {
  content: [
    {
      type: "text",
      text: "CANCELLED: The person didn't confirm. Nothing changed.",
    },
  ],
  isError: true,
  structuredContent: {
    code: "CANCELLED",
    error: "The person didn't confirm. Nothing changed.",
    status: 409,
  },
} as unknown as McpSchema.CallToolResult;

/**
 * The person's answer to the confirmation form, when this call carries one:
 * true for a yes, false for a no or a dismissal, undefined when not asked.
 */
const confirmationAnswer = Effect.map(
  Effect.serviceOption(McpSchema.McpRequestContext),
  (context): boolean | undefined => {
    if (context._tag === "None") {
      return undefined;
    }
    const answer = context.value.inputResponses?.[CONFIRM_INPUT] as
      | { action?: unknown; content?: Readonly<Record<string, unknown>> }
      | undefined;
    if (answer === undefined) {
      return undefined;
    }
    return answer.action === "accept" && answer.content?.confirm === true;
  }
);

/**
 * A destructive call without `confirm`: runs once the person said yes,
 * asks them when the client can, and otherwise runs as sent (the tool
 * refuses it for the missing `confirm`).
 */
const confirmedCall = (
  call: McpCall,
  name: string,
  input: Readonly<Record<string, unknown>>
) =>
  Effect.gen(function* () {
    if (!needsConfirmation(name, input)) {
      return yield* callTool(call, name, input);
    }
    const answer = yield* confirmationAnswer;
    if (answer === true) {
      return yield* callTool(call, name, { ...input, confirm: true });
    }
    if (answer === false) {
      return CONFIRMATION_DECLINED;
    }
    if (!(yield* canAskToConfirm)) {
      return yield* callTool(call, name, input);
    }
    return new McpSchema.InputRequired({
      inputRequests: {
        [CONFIRM_INPUT]: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message: confirmationMessage(name, input),
            requestedSchema: {
              type: "object",
              properties: {
                confirm: {
                  type: "boolean",
                  title: "Yes, go ahead",
                  default: false,
                },
              },
              required: ["confirm"],
            },
          },
        },
      },
    });
  });

/** The card view (MCP Apps); its sandbox origin follows the server's URL. */
const cardView = (env: Env) =>
  Effect.gen(function* () {
    const contents = yield* Effect.promise(async () =>
      buildAppResourceContents({
        filesOrigin: filesOrigin(env),
        html: "",
        mcpUrl: requireResources(env).mcp,
      })
    );
    const html = yield* readCardView(env);
    return {
      contents: contents.contents.map((content) => ({
        ...content,
        text: html,
      })),
    } as unknown as McpSchema.ReadResourceResult;
  }).pipe(
    Effect.catchTag("CardViewMissing", (missing) =>
      Effect.logError("[mcp] Card view missing").pipe(
        Effect.annotateLogs({ status: missing.status }),
        Effect.andThen(
          Effect.fail(
            new McpSchema.InternalError({ message: "mcp_card_view_missing" })
          )
        )
      )
    )
  );

/** The tools, the card view and the Teak skill, for one request's server. */
const registrations = (call: McpCall) =>
  Layer.mergeAll(
    skillRegistrations,
    McpServer.toolSource({
      list: listTools,
      call: (name, input) =>
        confirmedCall(call, name, input).pipe(Effect.provide(call.services)),
    }),
    McpServer.resource({
      uri: TEAK_APP_RESOURCE.uri,
      name: TEAK_APP_RESOURCE.name,
      description: TEAK_APP_RESOURCE.description,
      mimeType: TEAK_APP_RESOURCE.mimeType,
      content: cardView(call.env).pipe(Effect.provide(call.services)),
    })
  );

/** The request body, and its JSON; undefined when it isn't JSON. */
const readMessages = (request: Request) =>
  Effect.promise(() => request.text()).pipe(
    Effect.map((text) => {
      try {
        return { body: JSON.parse(text) as unknown, text };
      } catch {
        return { body: undefined, text };
      }
    })
  );

/** `handleMcpV1Request`. */
export const mcpRequest = (env: Env, request: Request) =>
  Effect.gen(function* () {
    if (request.method === "OPTIONS") {
      return withMcpCors(new Response(null, { status: 204 }));
    }
    const handoff = edgeHandoffFor(request);
    const caller =
      handedOffCaller(handoff, "mcp") ??
      (yield* authorizedCaller(env, request, "mcp").pipe(Effect.orDie));
    if (!("teakUserId" in caller)) {
      // A credential that didn't check out spends the shared limit.
      const limited =
        caller.status === 401
          ? yield* invalidAuthLimit(env, handoff).pipe(Effect.orDie)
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
    const { body, text } = yield* readMessages(request);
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
      const limited = yield* apiRequestLimit(caller).pipe(Effect.orDie);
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
    const call: McpCall = {
      caller,
      charged: !batch,
      env,
      origin: new URL(request.url).origin,
      services: yield* Effect.context<Bindings | TeakConfig>(),
    };
    // Bearer tokens, not cookies, so any page may call it, as any client
    // may: no host or origin check, and every answer carries the MCP CORS
    // headers.
    return withMcpCors(
      yield* serveMcpMessages(request, text, body, {
        maxBodyBytes: API_PROXY_MAX_BODY_BYTES,
        registrations: registrations(call),
        server: {
          ...MCP_SERVER_INFO,
          icons: MCP_SERVER_INFO.icons,
          instructions: MCP_SERVER_INSTRUCTIONS,
        },
      })
    );
  });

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
