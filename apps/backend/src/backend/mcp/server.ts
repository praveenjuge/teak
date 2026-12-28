import {
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationCall,
  type PublicApiOperationId,
  publicApiPath,
} from "@teak/api/contract";
import { v1ReadsBody } from "@teak/api/httpApi";
import { teakV1Tools } from "@teak/api/mcp/catalog";
import {
  isTeakV1Tool,
  type McpToolResult,
  mcpToolOutcome,
  runTeakV1Tool,
} from "@teak/api/mcp/tools";
import { TEAK_FILES_ORIGIN } from "@teak/shared/files/filesOrigins";
import {
  buildAppResourceContents,
  TEAK_APP_RESOURCE,
} from "@teak/shared/mcp/appResource";
import {
  Cause,
  Clock,
  type Context,
  Duration,
  Effect,
  Layer,
  Result,
  Schema,
} from "effect";
import { McpSchema, McpServer } from "effect/ai";
import { route } from "../../boundary/router";
import { API_PROXY_MAX_BODY_BYTES } from "../../edge/apiProxy";
import { jsonRpcRateLimited } from "../../edge/edgeRateLimit";
import { errorMessage } from "../../errors";
import { noteToolCall, noteVaultStart } from "../../telemetry/requestTiming";
import type { Bindings, TeakConfig } from "../../services";
import { readText, settings } from "../../services/config";
import { sha256Hex } from "../../services/crypto";
import { edgeHandoffFor, handedOffCaller } from "../auth/edgeHandoff";
import {
  type ApiRequestLimited,
  chargeRequest,
  invalidAuthLimit,
} from "../auth/rateLimits";
import { authorizedCaller, type V1Caller } from "../auth/v1Caller";
import type { Env } from "../env";
import { v1Operation } from "../reads/v1/operation";
import {
  apiJson,
  checkResources,
  protectedResourceUrl,
  withMcpCors,
} from "./discovery";
import {
  MAX_MCP_JSON_RPC_BATCH,
  MCP_SERVER_INFO,
  MCP_SERVER_INSTRUCTIONS,
} from "./protocol";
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
// vault call that runs an operation charges the caller's own, exact limit and
// refuses it once that is spent. A lone message over the limit is a 429 like
// the edge's; in a batch, each tool call is charged and refused on its own.
// Each call is timed for `mcp_tool_called` (src/telemetry/requestTiming.ts).

/** Operations answered on their own routes, never as a tool. */
const STANDALONE_OPERATIONS = new Set<PublicApiOperationId>([
  "disconnectOAuthConsent",
  "getApiDiscovery",
  "getHealth",
]);

interface McpCall {
  caller: V1Caller;
  /** The lone message's charge, once its operation made it. */
  charge: { limited?: ApiRequestLimited; made: boolean };
  ctx: object;
  env: Env;
  origin: string;
  services: Context.Context<Bindings | TeakConfig>;
}

const filesOrigin = (env: Env): string => {
  const base = readText(env, settings.filesBase);
  return base && URL.canParse(base) ? new URL(base).origin : TEAK_FILES_ORIGIN;
};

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
      const body = response.body;
      if (body) {
        yield* Effect.ignore(Effect.tryPromise(() => body.cancel()));
      }
      return yield* new CardViewMissing({ status: response.status });
    }
    cardViewHtml = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: (cause) => new CardViewMissing({ cause }),
    });
  }
  return cardViewHtml;
});

const executeOperation = (
  { caller, charge, ctx, origin }: McpCall,
  call: PublicApiOperationCall
) =>
  Effect.gen(function* () {
    if (STANDALONE_OPERATIONS.has(call.operationId)) {
      return apiJson(404, { code: "NOT_FOUND", error: "Route not found" });
    }
    const { method } = PUBLIC_API_OPERATIONS[call.operationId];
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
    charge.made = true;
    const response = yield* v1Operation(caller, {
      body:
        v1ReadsBody(call.operationId) && call.body !== undefined
          ? JSON.stringify(call.body)
          : "",
      idempotencyKey: new Headers(call.headers).get("Idempotency-Key"),
      method,
      operationId: call.operationId,
      params: { ...(call.params ?? {}) },
      url: url.href,
    }).pipe(
      Effect.catchTag("ApiRequestLimited", (limited) =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          charge.limited = limited;
          const { body, headers, status } = limited.refusal(now);
          return apiJson(status, body, headers);
        })
      )
    );
    noteVaultStart(ctx, response);
    return response;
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
        Effect.catchCause((cause) =>
          Effect.logError("[mcp] Tool call failed").pipe(
            Effect.annotateLogs({
              error: errorMessage(Cause.squash(cause)),
              tool: name,
            }),
            Effect.as(TOOL_CALL_FAILED as unknown as McpToolResult)
          )
        ),
        Effect.timed,
        Effect.map(([took, result]) => {
          noteToolCall(call.ctx, {
            ...mcpToolOutcome(result),
            duration_ms: Duration.toMillis(took),
            tool: name,
          });
          return result as unknown as McpSchema.CallToolResult;
        }),
        Effect.withSpan(`mcp tool ${name}`)
      )
    : Effect.fail(new Cause.NoSuchElementError(`Unknown tool: ${name}`));

// Destructive tools take `confirm: true`. A client that can ask its person
// (the 2026-07-28 revision, with form elicitation) sees `confirm` as
// optional; a call without it answers `input_required` with a yes/no form,
// and the client's next call carries the answer. Every other client still
// has to pass `confirm: true` itself.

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

const listedTools = () => teakV1Tools() as unknown as readonly ListedTool[];

const asksToConfirm = (tool: ListedTool) =>
  tool.inputSchema.properties?.confirm !== undefined;

const confirmedTool = (name: string) =>
  listedTools().find((tool) => tool.name === name && asksToConfirm(tool));

const canAskToConfirm = Effect.map(
  Effect.serviceOption(McpSchema.McpRequestContext),
  (context) =>
    context._tag === "Some" &&
    context.value.protocolVersion === "2026-07-28" &&
    context.value.clientCapabilities.elicitation !== undefined
);

const listTools = Effect.map(
  canAskToConfirm,
  (askable) =>
    (askable
      ? listedTools().map((tool) =>
          asksToConfirm(tool)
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
      : listedTools()) as unknown as McpSchema.Tool[]
);

const needsConfirmation = (
  name: string,
  input: Readonly<Record<string, unknown>>
) =>
  confirmedTool(name) !== undefined &&
  input.confirm !== true &&
  (name !== "teak_v1_bulk_cards" || input.operation === "delete");

const confirmationMessage = (
  name: string,
  input: Readonly<Record<string, unknown>>
) => {
  const tool = confirmedTool(name);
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
    const mcpUrlDigest = yield* sha256Hex(
      (yield* Effect.orDie(Effect.fromResult(checkResources(env)))).mcp
    );
    const html = yield* readCardView(env);
    return buildAppResourceContents({
      filesOrigin: filesOrigin(env),
      html,
      mcpUrlDigest,
    }) as unknown as McpSchema.ReadResourceResult;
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

const isToolCall = (message: unknown): boolean =>
  typeof message === "object" &&
  message !== null &&
  "method" in message &&
  message.method === "tools/call";

const readMessages = (request: Request) =>
  Effect.promise(() => request.text()).pipe(
    Effect.map((text) =>
      Result.try(() => ({ body: JSON.parse(text) as unknown, text })).pipe(
        Result.getOrElse(() => ({ body: undefined, text }))
      )
    )
  );

/** Runs the request's messages, charging a lone one to its caller. */
const chargedMessages = (
  env: Env,
  request: Request,
  ctx: object,
  caller: V1Caller,
  { body, lone, text }: { body: unknown; lone: boolean; text: string }
) =>
  Effect.gen(function* () {
    const charge: McpCall["charge"] = { made: false };
    // Only a tool call reaches the vault, which charges it there; anything
    // else is charged before it runs.
    if (lone && !isToolCall(Array.isArray(body) ? body[0] : body)) {
      yield* chargeRequest(caller);
      charge.made = true;
    }
    const call: McpCall = {
      caller,
      charge,
      ctx,
      env,
      origin: new URL(request.url).origin,
      services: yield* Effect.context<Bindings | TeakConfig>(),
    };
    // Bearer tokens, not cookies, so any page may call it, as any client
    // may: no host or origin check, and every answer carries the MCP CORS
    // headers.
    const answer = yield* serveMcpMessages(request, text, body, {
      maxBodyBytes: API_PROXY_MAX_BODY_BYTES,
      registrations: registrations(call),
      server: {
        ...MCP_SERVER_INFO,
        icons: MCP_SERVER_INFO.icons,
        instructions: MCP_SERVER_INSTRUCTIONS,
      },
    });
    if (lone) {
      if (charge.limited) {
        return yield* charge.limited;
      }
      if (!charge.made) {
        // The tool call was answered without its operation: bad arguments,
        // say, or a question for the person first.
        yield* chargeRequest(caller);
      }
    }
    return answer;
  });

export const mcpRequest = (env: Env, request: Request, ctx: object) =>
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
        const metadataUrl = yield* Effect.orDie(
          Effect.fromResult(protectedResourceUrl(env, request.url))
        );
        refused.headers.set(
          "WWW-Authenticate",
          `Bearer resource_metadata="${metadataUrl}"`
        );
      }
      return refused;
    }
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
    return yield* chargedMessages(env, request, ctx, caller, {
      body,
      lone: messages <= 1,
      text,
    }).pipe(
      Effect.catchTag("ApiRequestLimited", (limited) =>
        Effect.map(Clock.currentTimeMillis, (now) =>
          jsonRpcRateLimited(
            body,
            limited.refusal(now).headers,
            limited.retryAt ?? now
          )
        )
      ),
      Effect.orDie,
      Effect.map(withMcpCors)
    );
  });

/** `/mcp` (the router takes `/mcp/` as the same route). */
export const mcpRoutes = () =>
  (["GET", "POST", "DELETE", "OPTIONS"] as const).map((method) =>
    route(method, "/mcp", ({ ctx, env, request }) =>
      mcpRequest(env, request, ctx)
    )
  );
