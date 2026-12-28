import { WorkerEntrypoint } from "cloudflare:workers";
import { gatedEnv } from "../deletionGate/deletionGate";
import type { Env } from "../index";
import { type FilesOpParams, type FilesOpResult, runOp } from "./ops";
import type { FilesAiUsageAttribution } from "../protocol";
import { readText, settings } from "../services/config";
import { takeIsolateStart } from "../startup/isolate";
import { runQuickCard } from "../workflows/cardProcessing/quick";
import type { QuickCardRun } from "../workflows/dispatch";
import type { BackgroundEnv } from "../workflows/runtime";
import { runInWorkflow } from "../workflows/step";
import { RPC_OPS } from "./rpcOps";

type RpcOp = keyof typeof RPC_OPS;

type CamelCase<Name extends string> = Name extends `${infer Word}-${infer Rest}`
  ? `${Word}${Capitalize<CamelCase<Rest>>}`
  : Name;

/**
 * `CoreOps` over the `CORE` self-binding: a method per op in `RPC_OPS`, sent
 * the op's params and who its AI calls count against, answering its result or
 * throwing a `FilesOpError`.
 */
export type CoreOpMethods = {
  [Op in RpcOp as CamelCase<Op>]: (
    params: FilesOpParams<Op> & FilesAiUsageAttribution
  ) => Promise<FilesOpResult<Op>>;
} & Pick<CoreOps, "runCard">;

/** "embed-upsert" to "embedUpsert". */
export const coreOpMethod = (op: string): string =>
  op.replace(/-([a-z])/gu, (_dash, letter: string) => letter.toUpperCase());

/**
 * The backend's file and AI ops (src/backend/background/core.ts), over the
 * `CORE` self-binding: a fresh invocation, so heavy work never runs on a
 * vault Durable Object's thread. Never on the internet. A failure throws
 * `FilesOpError`, whose code, retryable flag and AI facts cross RPC.
 *
 * Its op methods are made from `RPC_OPS`, on the prototype because RPC only
 * reaches methods there.
 */
export class CoreOps extends WorkerEntrypoint<Env> {
  static {
    for (const op of Object.keys(RPC_OPS) as RpcOp[]) {
      Object.defineProperty(CoreOps.prototype, coreOpMethod(op), {
        value(this: CoreOps, params: FilesOpParams<RpcOp>) {
          return this.#run(op, params);
        },
      });
    }
  }

  /** Answers at once; the run goes on in this invocation. */
  runCard(run: QuickCardRun): void {
    takeIsolateStart();
    const env = gatedEnv(this.env) as unknown as BackgroundEnv;
    this.ctx.waitUntil(runInWorkflow(env, runQuickCard(env, run)));
  }

  #run<Op extends RpcOp>(
    op: Op,
    params: FilesOpParams<Op>
  ): Promise<FilesOpResult<Op>> {
    takeIsolateStart();
    return runOp(gatedEnv(this.env), op, params, {
      ctx: this.ctx,
      origin: readText(this.env, settings.filesBase),
    });
  }
}
