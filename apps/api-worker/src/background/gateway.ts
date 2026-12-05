import {
  parseWorkflowRpcBatchRequest,
  parseWorkflowRpcRequest,
  type WorkflowRpcGuard,
  type WorkflowRpcResponse,
} from "@teak/files-protocol";
import { convexToJson, jsonToConvex, type Value } from "convex/values";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { ReadError } from "../reads/appApi";
import { cards } from "../vault/schema";
import type { WriteContext } from "../writes/context";
import type { BackgroundContext } from "./context";

// teak-api's workflow gateway: what Convex's `workflowGateway.ts` is to a
// Workflow on Convex. A Core Worker run started for a vault calls it over the
// `TEAK_API_GATEWAY` service binding (the `WorkflowGateway` entrypoint),
// with the same requests it signs for Convex: a function by its Convex name
// (`card/processingRpc:getCardForProcessing`), Convex JSON arguments, an
// optional processing-revision guard, or a batch of queries and mutations.
// Each name maps to a hand port (`GATEWAY_FUNCTIONS`, src/background/
// registry.ts). Queries and mutations run as one write in the vault; a batch
// runs every op in the same transaction, the guard checked once before the
// first, so a stale run applies none of it. Actions may await (the Core
// Worker, D1) and change the vault through `ctx.write`.

/** A query or mutation: synchronous, inside the vault's transaction. */
interface GatewayWrite<A> {
  args: z.ZodType<A>;
  /**
   * The run's guard is required (`GUARDED_WORKFLOW_RPC_FUNCTIONS`): a write
   * without one is refused. A function may waive it for some arguments.
   */
  guarded?: boolean | ((args: A) => boolean);
  kind: "mutation" | "query";
  /**
   * Work that must await (D1) before the vault's transaction opens, as a
   * write reads its D1 facts first; `run` gets what it answers. A batch
   * prepares every op before its transaction.
   */
  prepare?: (bg: BackgroundContext, args: A) => Promise<unknown>;
  run: (ctx: WriteContext, args: A, prepared?: unknown) => unknown;
}

/** An action: may await, and writes through `ctx.write`. */
interface GatewayAction<A> {
  args: z.ZodType<A>;
  kind: "action";
  run: (ctx: BackgroundContext, args: A) => Promise<unknown>;
}

export type GatewayFunction<A = unknown> = GatewayWrite<A> | GatewayAction<A>;

export type GatewayFunctions = Record<string, GatewayFunction>;

/**
 * Builders that keep each port's arguments typed by its schema. Schemas are
 * strict, as Convex's validators are; IDs arrive as strings.
 */
export const gateway = {
  query: <S extends z.ZodType>(
    args: S,
    run: (ctx: WriteContext, args: z.infer<S>) => unknown
  ): GatewayFunction =>
    ({ args, kind: "query", run }) as unknown as GatewayFunction,
  mutation: <S extends z.ZodType, P = undefined>(
    args: S,
    run: (ctx: WriteContext, args: z.infer<S>, prepared: P) => unknown,
    options: {
      guarded?: boolean | ((args: z.infer<S>) => boolean);
      prepare?: (bg: BackgroundContext, args: z.infer<S>) => Promise<P>;
    } = {}
  ): GatewayFunction =>
    ({ args, kind: "mutation", run, ...options }) as unknown as GatewayFunction,
  action: <S extends z.ZodType>(
    args: S,
    run: (ctx: BackgroundContext, args: z.infer<S>) => Promise<unknown>
  ): GatewayFunction =>
    ({ args, kind: "action", run }) as unknown as GatewayFunction,
};

/** The guard's refusal codes (`WORKFLOW_RPC_ERROR_CODES`). */
const refuseRun = (code: "card_missing" | "stale_processing_revision") => {
  throw new ReadError({ code });
};

/**
 * `checkGuard`: the card still exists and is on the run's processing
 * revision, else the write is refused and the run ends as skipped.
 */
export const checkGuard = (ctx: WriteContext, guard: WorkflowRpcGuard) => {
  const [row] = ctx.vault
    .select({ processingRev: cards.processingRev })
    .from(cards)
    .where(eq(cards.id, guard.cardId))
    .limit(1)
    .all();
  if (!row) {
    refuseRun("card_missing");
  }
  if ((row?.processingRev ?? 0) !== guard.rev) {
    refuseRun("stale_processing_revision");
  }
};

/** What crossed the gateway wrong: Convex's `ArgumentValidationError`. */
class GatewayCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayCallError";
  }
}

const isGuarded = (fn: GatewayWrite<unknown>, args: unknown) =>
  typeof fn.guarded === "function" ? fn.guarded(args) : fn.guarded === true;

/** The function's arguments, decoded and checked by its schema. */
const decodeArgs = (fn: GatewayFunction, name: string, args: unknown) => {
  let value: Value;
  try {
    value = jsonToConvex(args as never);
  } catch {
    throw new GatewayCallError(`Invalid arguments for ${name}`);
  }
  const parsed = fn.args.safeParse(value);
  if (!parsed.success) {
    throw new GatewayCallError(
      `ArgumentValidationError: ${name}: ${parsed.error.issues[0]?.message ?? "invalid"}`
    );
  }
  return parsed.data;
};

/** `describeError`: a refusal's code and data, or an error's message. */
const describeError = (
  error: unknown
): { code?: string; data?: unknown; message: string } => {
  if (error instanceof ReadError) {
    const data = error.data;
    let code: string | undefined;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const field = (data as Record<string, Value>).code;
      code = field === undefined ? undefined : String(field);
    } else if (typeof data === "string") {
      code = data;
    }
    return {
      ...(code ? { code } : {}),
      data: convexToJson(data),
      message: error.message,
    };
  }
  return { message: error instanceof Error ? error.message : String(error) };
};

const encode = (value: unknown) => convexToJson((value ?? null) as Value);

export interface GatewayRunner {
  /** The context an action runs with. */
  background: BackgroundContext;
  /** Runs synchronous work as one write in the vault. */
  write: <T>(work: (ctx: WriteContext) => T) => Promise<T>;
}

/**
 * Serves one gateway request in the vault: a call or a batch, answered with
 * the envelope the Core Worker reads from Convex.
 */
export const serveGateway = async (
  functions: GatewayFunctions,
  runner: GatewayRunner,
  payload: unknown
): Promise<WorkflowRpcResponse> => {
  const kind =
    payload && typeof payload === "object"
      ? (payload as { kind?: unknown }).kind
      : undefined;
  if (kind === "batch") {
    return await serveBatch(functions, runner, payload);
  }
  const request = parseWorkflowRpcRequest(payload);
  if (!request) {
    return { error: { message: "Invalid workflow request" }, ok: false };
  }
  const fn = functions[request.name] as GatewayFunction | undefined;
  if (!fn || fn.kind !== request.kind) {
    return {
      error: { message: `Unknown workflow function ${request.name}` },
      ok: false,
    };
  }
  try {
    const args = decodeArgs(fn, request.name, request.args);
    if (fn.kind === "action") {
      return { ok: true, value: encode(await fn.run(runner.background, args)) };
    }
    if (request.guard === undefined && isGuarded(fn, args)) {
      throw new GatewayCallError(`${request.name} needs the run's guard`);
    }
    const { guard } = request;
    const prepared = await fn.prepare?.(runner.background, args);
    const value = await runner.write((ctx) => {
      if (guard) {
        checkGuard(ctx, guard);
      }
      return fn.run(ctx, args, prepared);
    });
    return { ok: true, value: encode(value) };
  } catch (error) {
    return { error: describeError(error), ok: false };
  }
};

/**
 * `runBatch` / `runQueryBatch`: the ops in order in one transaction, the
 * guard checked once first; a failed op refuses the whole batch and is
 * named by its index.
 */
const serveBatch = async (
  functions: GatewayFunctions,
  runner: GatewayRunner,
  payload: unknown
): Promise<WorkflowRpcResponse> => {
  const batch = parseWorkflowRpcBatchRequest(payload);
  if (!batch) {
    return { error: { message: "Invalid workflow batch" }, ok: false };
  }
  const ops: {
    args: unknown;
    fn: GatewayWrite<unknown>;
    prepared?: unknown;
  }[] = [];
  for (const [index, op] of batch.ops.entries()) {
    const fn = functions[op.name];
    // A batch op is a query or a mutation; an action never matches one.
    if (!fn || fn.kind === "action" || fn.kind !== op.kind) {
      return {
        error: { index, message: `Unknown workflow function ${op.name}` },
        ok: false,
      };
    }
    try {
      const args = decodeArgs(fn, op.name, op.args);
      if (batch.guard === undefined && isGuarded(fn, args)) {
        throw new GatewayCallError(`${op.name} needs the run's guard`);
      }
      ops.push({ args, fn });
    } catch (error) {
      return { error: { ...describeError(error), index }, ok: false };
    }
  }
  for (const [index, op] of ops.entries()) {
    try {
      op.prepared = await op.fn.prepare?.(runner.background, op.args);
    } catch (error) {
      return { error: { ...describeError(error), index }, ok: false };
    }
  }
  let failedAt: number | undefined;
  try {
    const values = await runner.write((ctx) => {
      if (batch.guard) {
        checkGuard(ctx, batch.guard);
      }
      return ops.map(({ args, fn, prepared }, index) => {
        failedAt = index;
        return encode(fn.run(ctx, args, prepared));
      });
    });
    return { ok: true, value: values };
  } catch (error) {
    // The guard is checked before the first op, so its refusal names none.
    return {
      error: {
        ...describeError(error),
        ...(failedAt === undefined ? {} : { index: failedAt }),
      },
      ok: false,
    };
  }
};
