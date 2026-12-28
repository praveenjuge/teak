import { matchPublicApiOperation } from "@teak/api/contract";
import type {
  ServerEventCatalog,
  ServerEventName,
} from "@teak/shared/telemetry/analytics";
import { Clock, Effect, Random } from "effect";
import { type ApiCardSource, clientSource } from "../backend/auth/v1Caller";
import { isMcpPathname, upstreamPathFor } from "../edge/apiProxy";
import type { AnalyticsEventItem } from "../protocol";
import { readSecret, settings } from "../services/config";
import { uuidUnsafe } from "../services/crypto";
import {
  type VaultStart,
  vaultStartOf,
  WORKER_START,
} from "../startup/isolate";
import { sendBackendEvents, type TelemetryEnvVars } from "./telemetry";

// How long API and MCP requests take, for every caller. The apps time their
// own calls, but the CLI, MCP clients and API keys report nothing, so the
// Worker sends a sample itself: `api_request` for a `/v1` or `/mcp` request
// and `mcp_tool_called` for each tool call in it. Every request that started
// a new isolate, here or in the vault, is sent; `sample_rate` weighs the rest.
// The events name no one.

type Ctx = Pick<ExecutionContext, "waitUntil">;

type ToolCall = Pick<
  ServerEventCatalog["mcp_tool_called"],
  "duration_ms" | "outcome" | "status" | "tool"
>;

interface RequestNotes {
  source?: ApiCardSource | "unknown";
  readonly tools: ToolCall[];
  vaultStart?: VaultStart;
}

// Facts found deep in a request, kept by its invocation's `ctx`, the one
// object every layer from the edge to the backend shares.
const notes = new WeakMap<object, RequestNotes>();

const notesOf = (ctx: object): RequestNotes => {
  let found = notes.get(ctx);
  if (!found) {
    found = { tools: [] };
    notes.set(ctx, found);
  }
  return found;
};

/** Notes who a request is from, once its credential was checked. */
export const noteCaller = (
  ctx: object,
  source: ApiCardSource | undefined
): void => {
  notesOf(ctx).source = source ?? "unknown";
};

export const noteToolCall = (ctx: object, call: ToolCall): void => {
  notesOf(ctx).tools.push(call);
};

/** Notes that a tool call's vault had to start; its answer drops headers. */
export const noteVaultStart = (ctx: object, response: Response): void => {
  const start = vaultStartOf(response);
  if (start) {
    notesOf(ctx).vaultStart = start;
  }
};

/** The part of requests sent; one that started an isolate always is. */
const SAMPLE_RATE = 0.2;

const routeOf = (request: Request): string | null => {
  const path = upstreamPathFor(new URL(request.url).pathname);
  if (path === null || request.method === "OPTIONS") {
    return null;
  }
  return isMcpPathname(path)
    ? "mcp"
    : (matchPublicApiOperation(request.method, path)?.operationId ?? null);
};

const outcomeOf = (status: number) => {
  if (status < 400) {
    return "ok";
  }
  return status === 401 ? "unauthorized" : "error";
};

const errorCodeOf = (response: Response) =>
  Effect.tryPromise(() => response.clone().json()).pipe(
    Effect.map((body) => (body as { code?: unknown } | null)?.code),
    Effect.map((code) => (typeof code === "string" ? code : undefined)),
    Effect.orElseSucceed(() => undefined)
  );

const event = <Name extends ServerEventName>(
  name: Name,
  properties: ServerEventCatalog[Name],
  at: number
): AnalyticsEventItem => ({
  event: name,
  properties: { surface: "backend", ...properties },
  timestamp: new Date(at).toISOString(),
  type: "analytics-event",
  uuid: uuidUnsafe(),
});

const record = Effect.fnUntraced(function* (
  env: TelemetryEnvVars,
  ctx: Ctx,
  request: Request,
  response: Response,
  { coldStart, durationMs }: { coldStart: boolean; durationMs: number }
) {
  const route = routeOf(request);
  if (route === null || !readSecret(env, settings.posthogProjectToken)) {
    return;
  }
  const noted = notes.get(ctx);
  const vaultStart = noted?.vaultStart ?? vaultStartOf(response);
  const always = coldStart || vaultStart === "isolate";
  if (!always && (yield* Random.next) >= SAMPLE_RATE) {
    return;
  }
  const at = yield* Clock.currentTimeMillis;
  const errorCode =
    response.status >= 400 ? yield* errorCodeOf(response) : undefined;
  const colo = (request as { cf?: { colo?: unknown } }).cf?.colo;
  const shared = {
    cold_start: coldStart,
    sample_rate: always ? 1 : SAMPLE_RATE,
  };
  ctx.waitUntil(
    Effect.runPromise(
      sendBackendEvents(env, [
        event(
          "api_request",
          {
            ...shared,
            // The edge leaves an app's session unchecked; the app names itself.
            caller_source: noted?.source ?? clientSource(request),
            ...(typeof colo === "string" ? { colo } : {}),
            duration_ms: durationMs,
            ...(errorCode ? { error_code: errorCode } : {}),
            outcome: outcomeOf(response.status),
            route,
            status: response.status,
            ...(vaultStart ? { vault_start: vaultStart } : {}),
          },
          at
        ),
        ...(noted?.tools ?? []).map((tool) =>
          event("mcp_tool_called", { ...shared, ...tool }, at)
        ),
      ])
    )
  );
});

const markedColdStart = (response: Response): Response => {
  // A WebSocket's 101 answer carries the socket: copying it would drop it.
  if (response.status === 101) {
    return response;
  }
  const marked = new Response(response.body, response);
  marked.headers.append("Server-Timing", WORKER_START);
  return marked;
};

/**
 * Answers `request` with `serve`, and sends a sample of its timing.
 * `coldStart` is what `takeIsolateStart` said as the request came in: such an
 * answer says so in `Server-Timing`, so a probe can tell what it waited for.
 */
export const timedRequest = <E, R>(
  options: {
    coldStart: boolean;
    ctx: Ctx;
    env: TelemetryEnvVars;
    request: Request;
  },
  serve: Effect.Effect<Response, E, R>
): Effect.Effect<Response, E, R> =>
  Effect.gen(function* () {
    const { coldStart, ctx, env, request } = options;
    const startedAt = yield* Clock.currentTimeMillis;
    const response = yield* serve;
    const durationMs = (yield* Clock.currentTimeMillis) - startedAt;
    yield* record(env, ctx, request, response, { coldStart, durationMs });
    return coldStart ? markedColdStart(response) : response;
  });
