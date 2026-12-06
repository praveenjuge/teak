import type { DispatchItem } from "@teak/files-protocol";
import { toWireJson, type Value } from "@teak/shared/wireValue";
import { backgroundContext } from "../background/context";
import type { CoreBackground } from "../background/core";
import { serveGateway } from "../background/gateway";
import { GATEWAY_FUNCTIONS } from "../background/registry";
import type { ReadEnv } from "../reads/context";
import type { Scenario } from "./vaultScenario";
import { TEAK_USER } from "./vaultScenario";

// A fake Core Worker for background-work tests: its ops over `CORE` answer
// what a test sets per op (an answer, or `{ fail: code }` for a declined op),
// its background stand-in records what the outbox dispatched, and a gateway
// call runs as a Workflow's call does.

export type CoreAnswer =
  | unknown
  | { fail: string; status?: number }
  | ((params: Record<string, any>) => unknown);

export interface FakeCore {
  answers: Record<string, CoreAnswer>;
  calls: { op: string; params: Record<string, any> }[];
  dispatched: DispatchItem[];
  /** The scenario's environment with both Core Worker bindings. */
  env: () => ReadEnv & { CORE_BACKGROUND: CoreBackground };
}

const isFailure = (
  answer: unknown
): answer is { fail: string; status?: number } =>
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
          run: async ({
            op,
            params,
          }: {
            op: string;
            params: Record<string, any>;
          }) => {
            core.calls.push({ op, params });
            const set = core.answers[op];
            const answer = typeof set === "function" ? await set(params) : set;
            if (answer === undefined) {
              return {
                envelope: {
                  ok: false,
                  error: { code: "INTERNAL", message: "no fake" },
                },
                status: 500,
              };
            }
            if (isFailure(answer)) {
              return {
                envelope: {
                  ok: false,
                  error: { code: answer.fail, message: answer.fail },
                },
                status: answer.status ?? 400,
              };
            }
            return { envelope: { ok: true, data: answer }, status: 200 };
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

/** The background context a gateway call or a sweep runs with. */
export const backgroundFor = (
  world: Scenario,
  core: FakeCore,
  now: () => number = Date.now
) => backgroundContext(world.writeStores, core.env(), TEAK_USER, now);

/** A Workflow's call through the vault's gateway; throws when refused. */
export const gatewayCall = async <T = any>(
  world: Scenario,
  core: FakeCore,
  kind: "mutation" | "query",
  name: string,
  args: Record<string, unknown>
): Promise<T> => {
  const bg = backgroundFor(world, core);
  const answer = await serveGateway(
    GATEWAY_FUNCTIONS,
    { background: bg, write: bg.write },
    { args: toWireJson(args as Value), kind, name }
  );
  if (!answer.ok) {
    throw new Error(answer.error.message);
  }
  return answer.value as T;
};
