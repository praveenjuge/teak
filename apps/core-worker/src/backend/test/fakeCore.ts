import {
  type DispatchItem,
  type FilesErrorCode,
  FilesOpError,
  type WorkflowRpcGuard,
} from "@teak/files-protocol";
import { backgroundContext } from "../background/context";
import type { CoreBackground } from "../background/core";
import {
  type PortOp,
  type PortRunner,
  type Ports,
  runPort,
  runPortBatch,
} from "../background/ports";
import { WORKFLOW_PORTS } from "../background/registry";
import type { ReadEnv } from "../reads/context";
import type { Scenario } from "./vaultScenario";
import { TEAK_USER } from "./vaultScenario";

// A fake Core Worker for background-work tests: its ops over `CORE` answer
// what a test sets per op (an answer, or `{ fail: code }` for a declined op),
// its background stand-in records what the outbox dispatched, and a
// Workflow's call runs as it does in the vault.

export type CoreAnswer =
  | unknown
  | { fail: string }
  | ((params: Record<string, any>) => unknown);

export interface FakeCore {
  answers: Record<string, CoreAnswer>;
  calls: { op: string; params: Record<string, any> }[];
  dispatched: DispatchItem[];
  /** The scenario's environment with both Core Worker bindings. */
  env: () => ReadEnv & { CORE_BACKGROUND: CoreBackground };
}

const isFailure = (answer: unknown): answer is { fail: string } =>
  Boolean(answer && typeof answer === "object" && "fail" in answer);

export const fakeCore = (world: () => Scenario): FakeCore => {
  const core: FakeCore = {
    answers: {},
    calls: [],
    dispatched: [],
    env: () =>
      ({
        ...world().env,
        CORE: {
          run: async (op: string, params: Record<string, any>) => {
            core.calls.push({ op, params });
            const set = core.answers[op];
            const answer = typeof set === "function" ? await set(params) : set;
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
          },
        },
        CORE_BACKGROUND: {
          aiBackfill: () => Promise.resolve(),
          dispatch: (_vault: string, items: DispatchItem[]) => {
            core.dispatched.push(...items);
            return Promise.resolve({
              results: items.map((_, index) => ({ index, ok: true })),
            });
          },
          endings: () => Promise.resolve([]),
          events: (items: unknown[]) =>
            Promise.resolve({
              results: items.map((_, index) => ({ index, ok: true })),
            }),
        },
      }) as unknown as ReadEnv & { CORE_BACKGROUND: CoreBackground },
  };
  return core;
};

/** The background context a Workflow's call or a sweep runs with. */
export const backgroundFor = (
  world: Scenario,
  core: FakeCore,
  now: () => number = Date.now
) => backgroundContext(world.writeStores, core.env(), TEAK_USER, now);

/** A Workflow's call to one of the vault's functions; throws when refused. */
export const portCall = async <T = any>(
  world: Scenario,
  core: FakeCore,
  name: string,
  args: Record<string, unknown>
): Promise<T> => {
  const bg = backgroundFor(world, core);
  return (await runPort(
    WORKFLOW_PORTS,
    { background: bg, write: bg.write },
    name,
    args
  )) as T;
};

/** A refusal's code, index and message, as a test reads them. */
export type Settled =
  | { ok: true; value: any }
  | { error: { code?: string; index?: number; message: string }; ok: false };

export const settle = async (run: () => Promise<unknown>): Promise<Settled> => {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    const { code, index, message } = error as {
      code?: string;
      index?: number;
      message: string;
    };
    return {
      error: {
        ...(code === undefined ? {} : { code }),
        ...(index === undefined ? {} : { index }),
        message,
      },
      ok: false,
    };
  }
};

/** A workflow request in a test: one call, or a batch. */
export type PortRequest =
  | { args: unknown; guard?: WorkflowRpcGuard; name: string }
  | { guard?: WorkflowRpcGuard; ops: PortOp[] };

/** Runs a request against `ports`, settled as `Settled`. */
export const servePorts = (
  ports: Ports,
  runner: PortRunner,
  request: PortRequest
): Promise<Settled> =>
  settle(() =>
    "ops" in request
      ? runPortBatch(ports, runner, request.ops, request.guard)
      : runPort(ports, runner, request.name, request.args, request.guard)
  );
