import { Cause, Effect } from "effect";
import { tryCall } from "../../boundary/call";
import {
  type FilesErrorCode,
  FilesOpError,
  type WorkflowRpcGuard,
} from "../../protocol";
import { CardProcessingVault } from "../../workflows/cardProcessing/vault/rpc";
import { ExportVault } from "../../workflows/export/vault/rpc";
import { ImportVault } from "../../workflows/import/vault/rpc";
import type { BackgroundContext } from "../background/context";
import { backgroundContext } from "../background/context";
import { completeRun } from "../background/dispatch";
import { inVault, type VaultCall } from "../background/vaultCall";
import type { ReadEnv } from "../reads/context";
import { fakeCoreBindings } from "./coreBindings";
import { opOfMethod } from "./coreOps";
import type { Scenario } from "./vaultScenario";
import { TEAK_USER } from "./vaultScenario";

// A fake Core Worker for background-work tests: its ops over `CORE` answer
// what a test sets per op (an answer, or `{ fail: code }` for a declined op),
// its Workflows and queues record what the outbox dispatched
// (test/coreBindings.ts), and a Workflow's call runs as it does in the vault.

export type CoreAnswer =
  | unknown
  | { fail: string }
  | ((params: Record<string, any>) => unknown);

export interface FakeCore {
  answers: Record<string, CoreAnswer>;
  /** What the outbox handed the Core Worker since the last `env()`. */
  bindings: ReturnType<typeof fakeCoreBindings>;
  calls: { op: string; params: Record<string, any> }[];
  /** The scenario's environment with the Core Worker's bindings. */
  env: () => ReadEnv;
}

const isFailure = (answer: unknown): answer is { fail: string } =>
  Boolean(answer && typeof answer === "object" && "fail" in answer);

export const fakeCore = (world: () => Scenario): FakeCore => {
  const core: FakeCore = {
    answers: {},
    calls: [],
    bindings: fakeCoreBindings(),
    env: () => {
      core.bindings = fakeCoreBindings();
      return {
        ...world().env,
        ...core.bindings.env,
        // Each `CoreOps` method (`embedUpsert`) answers as its op
        // (`embed-upsert`) is set.
        CORE: new Proxy(
          {},
          {
            get: (_target, method) =>
              typeof method === "string"
                ? (params: Record<string, any>) =>
                    Effect.runPromise(
                      Effect.gen(function* () {
                        const op = opOfMethod(method);
                        core.calls.push({ op, params });
                        const set = core.answers[op];
                        const answer =
                          typeof set === "function"
                            ? yield* tryCall({
                                try: () => set(params),
                                catch: (cause) => new Cause.UnknownError(cause),
                              }).pipe(
                                Effect.catch((error) => Effect.die(error.cause))
                              )
                            : set;
                        if (answer === undefined) {
                          throw new FilesOpError({
                            code: "INTERNAL",
                            detail: "no fake",
                            retryable: true,
                          });
                        }
                        if (isFailure(answer)) {
                          throw new FilesOpError({
                            code: answer.fail as FilesErrorCode,
                            detail: answer.fail,
                            retryable: true,
                          });
                        }
                        return answer;
                      })
                    )
                : undefined,
          }
        ),
      } as unknown as ReadEnv;
    },
  };
  return core;
};

/** The background context a Workflow's call or a sweep runs with. */
export const backgroundFor = (
  world: Scenario,
  core: FakeCore,
  now: () => number = Date.now
) => backgroundContext(world.writeStores, core.env(), TEAK_USER, now);

/** A Workflow's call to one of the vault's methods; throws when refused. */
export const portCall = <T = any>(
  world: Scenario,
  core: FakeCore,
  name: string,
  args: Record<string, unknown>
): Promise<T> =>
  callVault(backgroundFor(world, core), { args, name }) as Promise<T>;

/** A Workflow's call in a test: a method of a pipeline's vault target. */
export interface VaultRequest {
  args: unknown;
  guard?: WorkflowRpcGuard;
  name: string;
}

/**
 * Runs a request as `UserVault` runs a run's call: the method of the first
 * pipeline target that has it (`completeDispatch` on the vault itself).
 */
export const callVault = (
  bg: BackgroundContext,
  { args, guard, name }: VaultRequest
): Promise<unknown> => {
  const call: VaultCall = {
    bg,
    ...(guard ? { guard } : {}),
    settled: () => Effect.runPromise(Effect.void),
  };
  if (name === "completeDispatch") {
    return inVault(call, (ctx) => {
      completeRun(ctx, args as Parameters<typeof completeRun>[1]);
      return null;
    });
  }
  for (const target of [
    new CardProcessingVault(call),
    new ExportVault(call),
    new ImportVault(call),
  ]) {
    const method = (target as unknown as Record<string, unknown>)[name];
    if (typeof method === "function" && name !== "constructor") {
      return Reflect.apply(method, target, [args]) as Promise<unknown>;
    }
  }
  return Effect.runPromise(Effect.die(new Error(`No vault method ${name}`)));
};

/** A refusal's code and message, as a test reads them. */
export type Settled =
  | { ok: true; value: any }
  | { error: { code?: string; message: string }; ok: false };

export const settle = (run: () => Promise<unknown>): Promise<Settled> =>
  Effect.runPromise(
    Effect.tryPromise(run).pipe(
      Effect.match({
        onSuccess: (value): Settled => ({ ok: true, value }),
        onFailure: ({ cause }): Settled => {
          const { code, message } = cause as { code?: string; message: string };
          return {
            error: { ...(code === undefined ? {} : { code }), message },
            ok: false,
          };
        },
      })
    )
  );
/** Runs a request against the vault, settled as `Settled`. */
export const serveVault = (
  bg: BackgroundContext,
  request: VaultRequest
): Promise<Settled> => settle(() => callVault(bg, request));
