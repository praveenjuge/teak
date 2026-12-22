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
import { thrownBy } from "../background/causeMessage";
import type { BackgroundContext } from "../background/context";
import { backgroundContext } from "../background/context";
import { completeRun } from "../background/dispatch";
import { inVault, type VaultCall } from "../background/vaultCall";
import type { ReadEnv } from "../reads/context";
import { fakeCoreBindings } from "./coreBindings";
import { opOfMethod } from "./coreOps";
import type { Scenario } from "./vaultScenario";
import { TEAK_USER } from "./vaultScenario";

export type CoreAnswer =
  | unknown
  | { fail: string }
  | ((params: Record<string, any>) => unknown);

export interface FakeCore {
  answers: Record<string, CoreAnswer>;
  bindings: ReturnType<typeof fakeCoreBindings>;
  calls: { op: string; params: Record<string, any> }[];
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

export const backgroundFor = (
  world: Scenario,
  core: FakeCore,
  now: () => number = Date.now
) => backgroundContext(world.writeStores, core.env(), TEAK_USER, now);

export const portCall = <T = any>(
  world: Scenario,
  core: FakeCore,
  name: string,
  args: Record<string, unknown>
): Effect.Effect<T, unknown> =>
  callVault(backgroundFor(world, core), { args, name }) as Effect.Effect<
    T,
    unknown
  >;

export interface VaultRequest {
  args: unknown;
  guard?: WorkflowRpcGuard;
  name: string;
}

export const callVault = (
  bg: BackgroundContext,
  { args, guard, name }: VaultRequest
): Effect.Effect<unknown, unknown> => {
  const call: VaultCall = {
    bg,
    ...(guard ? { guard } : {}),
    settled: Effect.void,
  };
  if (name === "completeDispatch") {
    return Effect.promise(() =>
      inVault(call, (ctx) =>
        Effect.as(
          completeRun(ctx, args as Parameters<typeof completeRun>[1]),
          null
        )
      )
    );
  }
  for (const target of [
    new CardProcessingVault(call),
    new ExportVault(call),
    new ImportVault(call),
  ]) {
    const method = (target as unknown as Record<string, unknown>)[name];
    if (typeof method === "function" && name !== "constructor") {
      return Effect.promise(() =>
        Reflect.apply(method, target, [args])
      ) as Effect.Effect<unknown, unknown>;
    }
  }
  return Effect.die(new Error(`No vault method ${name}`));
};

export type Settled =
  | { ok: true; value: any }
  | { error: { code?: string; message: string }; ok: false };

export const settle = (
  run: () => Effect.Effect<unknown, unknown>
): Effect.Effect<Settled> =>
  Effect.suspend(run).pipe(
    Effect.catchCause((cause) => Effect.fail(thrownBy(cause))),
    Effect.match({
      onSuccess: (value): Settled => ({ ok: true, value }),
      onFailure: (cause): Settled => {
        const { code, message } = cause as { code?: string; message: string };
        return {
          error: { ...(code === undefined ? {} : { code }), message },
          ok: false,
        };
      },
    })
  );
export const serveVault = (
  bg: BackgroundContext,
  request: VaultRequest
): Effect.Effect<Settled, unknown> => settle(() => callVault(bg, request));
