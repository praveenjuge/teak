import type { WorkflowRpcGuard } from "@teak/files-protocol";
import type { Value } from "@teak/shared/wireValue";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { ReadError } from "../reads/appApi";
import { cards } from "../vault/schema";
import type { WriteContext } from "../writes/context";
import type { BackgroundContext } from "./context";

// The vault's functions a Workflow calls (`UserVault.workflowCall` and
// `workflowBatch`), by name (`WORKFLOW_PORTS`, registry.ts). Queries and
// mutations run as one write in the vault; a batch runs every op in the same
// transaction, the guard checked once before the first, so a stale run
// applies none of it. Actions may await (the Core Worker, D1) and change the
// vault through `ctx.write`. The caller's types come from these definitions
// (src/workflows/backend.ts).

/** A read inside the vault's transaction. */
export interface QueryPort<S extends z.ZodType = z.ZodType, R = unknown> {
  args: S;
  kind: "query";
  // biome-ignore lint/style/useConsistentMethodSignatures: method syntax keeps each port assignable to `Port` (parameter bivariance).
  run(ctx: WriteContext, args: z.output<S>): R;
}

/** A write inside the vault's transaction. */
export interface MutationPort<
  S extends z.ZodType = z.ZodType,
  R = unknown,
  P = unknown,
> {
  args: S;
  /**
   * The run's guard is required: a write without one is refused. A
   * function may waive it for some arguments.
   */
  guarded?: boolean | ((args: z.output<S>) => boolean);
  kind: "mutation";
  /**
   * Work that must await (D1) before the vault's transaction opens, as a
   * write reads its D1 facts first; `run` gets what it answers. A batch
   * prepares every op before its transaction.
   */
  // biome-ignore lint/style/useConsistentMethodSignatures: method syntax keeps each port assignable to `Port` (parameter bivariance).
  prepare?(bg: BackgroundContext, args: z.output<S>): Promise<P>;
  // biome-ignore lint/style/useConsistentMethodSignatures: method syntax keeps each port assignable to `Port` (parameter bivariance).
  run(ctx: WriteContext, args: z.output<S>, prepared: P): R;
}

/** Work that may await, and writes through `ctx.write`. */
export interface ActionPort<S extends z.ZodType = z.ZodType, R = unknown> {
  args: S;
  kind: "action";
  // biome-ignore lint/style/useConsistentMethodSignatures: method syntax keeps each port assignable to `Port` (parameter bivariance).
  run(ctx: BackgroundContext, args: z.output<S>): Promise<R>;
}

export type Port = QueryPort | MutationPort | ActionPort;

export type Ports = Record<string, Port>;

/** Builders that keep each port's arguments typed by its schema. */
export const port = {
  query: <S extends z.ZodType, R>(
    args: S,
    run: (ctx: WriteContext, args: z.output<S>) => R
  ): QueryPort<S, R> => ({ args, kind: "query", run }),
  mutation: <S extends z.ZodType, R, P = undefined>(
    args: S,
    run: (ctx: WriteContext, args: z.output<S>, prepared: P) => R,
    options: {
      guarded?: boolean | ((args: z.output<S>) => boolean);
      prepare?: (bg: BackgroundContext, args: z.output<S>) => Promise<P>;
    } = {}
  ): MutationPort<S, R, P> => ({ args, kind: "mutation", run, ...options }),
  action: <S extends z.ZodType, R>(
    args: S,
    run: (ctx: BackgroundContext, args: z.output<S>) => Promise<R>
  ): ActionPort<S, R> => ({ args, kind: "action", run }),
};

/**
 * Why the vault refused a call, as it crosses RPC: Workers RPC keeps an
 * error's own properties but not its class, so the caller reads `name`,
 * `code` and `index`.
 */
export class VaultCallError extends Error {
  readonly code: string | undefined;
  readonly data: unknown;
  /** In a batch, the op that failed. */
  readonly index: number | undefined;
  constructor(
    message: string,
    { code, data, index }: { code?: string; data?: unknown; index?: number }
  ) {
    super(message);
    this.name = "VaultCallError";
    this.code = code;
    this.data = data;
    this.index = index;
  }
}

/** A refusal's code and data (a `ReadError`'s), or an error's message. */
const refusal = (error: unknown, index?: number): VaultCallError => {
  if (error instanceof VaultCallError) {
    return error;
  }
  if (error instanceof ReadError) {
    const { data } = error;
    let code: string | undefined;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const field = (data as Record<string, Value>).code;
      code = field === undefined ? undefined : String(field);
    } else if (typeof data === "string") {
      code = data;
    }
    return new VaultCallError(error.message, { code, data, index });
  }
  return new VaultCallError(
    error instanceof Error ? error.message : String(error),
    { index }
  );
};

/**
 * The card still exists and is on the run's processing revision, else the
 * write is refused (`WORKFLOW_RPC_ERROR_CODES`) and the run ends as skipped.
 */
export const checkGuard = (ctx: WriteContext, guard: WorkflowRpcGuard) => {
  const [row] = ctx.vault
    .select({ processingRev: cards.processingRev })
    .from(cards)
    .where(eq(cards.id, guard.cardId))
    .limit(1)
    .all();
  if (!row) {
    throw new VaultCallError("card_missing", { code: "card_missing" });
  }
  if ((row.processingRev ?? 0) !== guard.rev) {
    throw new VaultCallError("stale_processing_revision", {
      code: "stale_processing_revision",
    });
  }
};

const isGuarded = (fn: MutationPort, args: unknown) =>
  typeof fn.guarded === "function" ? fn.guarded(args) : fn.guarded === true;

const portOf = (ports: Ports, name: unknown): Port => {
  const fn = typeof name === "string" ? ports[name] : undefined;
  if (!(fn && Object.hasOwn(ports, name as string))) {
    throw new VaultCallError(`Unknown workflow function ${String(name)}`, {});
  }
  return fn;
};

/** The function's arguments, checked by its schema. */
const parseArgs = (fn: Port, name: string, args: unknown): unknown => {
  const parsed = fn.args.safeParse(args ?? {});
  if (!parsed.success) {
    throw new VaultCallError(
      `ArgumentValidationError: ${name}: ${parsed.error.issues[0]?.message ?? "invalid"}`,
      {}
    );
  }
  return parsed.data;
};

export interface PortRunner {
  /** The context an action runs with. */
  background: BackgroundContext;
  /** Runs synchronous work as one write in the vault. */
  write: <T>(work: (ctx: WriteContext) => T) => Promise<T>;
}

/** One op of a batch: a query or a mutation, by name. */
export interface PortOp {
  args: unknown;
  name: string;
}

/** The most ops one batch may carry. */
export const MAX_BATCH_OPS = 16;

/** Runs one call in the vault; a refusal throws a `VaultCallError`. */
export const runPort = async (
  ports: Ports,
  runner: PortRunner,
  name: string,
  args: unknown,
  guard?: WorkflowRpcGuard
): Promise<unknown> => {
  try {
    const fn = portOf(ports, name);
    const parsed = parseArgs(fn, name, args);
    if (fn.kind === "action") {
      return (await fn.run(runner.background, parsed)) ?? null;
    }
    if (fn.kind === "mutation" && !guard && isGuarded(fn, parsed)) {
      throw new VaultCallError(`${name} needs the run's guard`, {});
    }
    const prepared =
      fn.kind === "mutation"
        ? await fn.prepare?.(runner.background, parsed)
        : undefined;
    return await runner.write((ctx) => {
      if (guard) {
        checkGuard(ctx, guard);
      }
      return fn.run(ctx, parsed, prepared) ?? null;
    });
  } catch (error) {
    throw refusal(error);
  }
};

/**
 * The ops in order in one transaction, the guard checked once first; a
 * failed op refuses the whole batch and is named by its index.
 */
export const runPortBatch = async (
  ports: Ports,
  runner: PortRunner,
  ops: readonly PortOp[],
  guard?: WorkflowRpcGuard
): Promise<unknown[]> => {
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > MAX_BATCH_OPS) {
    throw new VaultCallError("Invalid workflow batch", {});
  }
  const ready: {
    args: unknown;
    fn: QueryPort | MutationPort;
    prepared?: unknown;
  }[] = [];
  for (const [index, op] of ops.entries()) {
    try {
      const fn = portOf(ports, op?.name);
      if (fn.kind === "action") {
        throw new VaultCallError(`Unknown workflow function ${op.name}`, {});
      }
      const args = parseArgs(fn, op.name, op.args);
      if (fn.kind === "mutation" && !guard && isGuarded(fn, args)) {
        throw new VaultCallError(`${op.name} needs the run's guard`, {});
      }
      ready.push({ args, fn });
    } catch (error) {
      throw refusal(error, index);
    }
  }
  for (const [index, op] of ready.entries()) {
    try {
      op.prepared =
        op.fn.kind === "mutation"
          ? await op.fn.prepare?.(runner.background, op.args)
          : undefined;
    } catch (error) {
      throw refusal(error, index);
    }
  }
  let failedAt: number | undefined;
  try {
    return await runner.write((ctx) => {
      if (guard) {
        checkGuard(ctx, guard);
      }
      return ready.map(({ args, fn, prepared }, index) => {
        failedAt = index;
        return fn.run(ctx, args, prepared) ?? null;
      });
    });
  } catch (error) {
    // The guard is checked before the first op, so its refusal names none.
    throw refusal(error, failedAt);
  }
};
