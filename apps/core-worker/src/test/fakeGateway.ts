import type { WorkflowRpcGuard } from "@teak/files-protocol";
import {
  type MutationPort,
  type PortOp,
  VaultCallError,
} from "../backend/background/ports";
import { WORKFLOW_PORTS } from "../backend/background/registry";
import { errorMessage } from "../errors";
import type { VaultWorkflowCalls } from "../workflows/backend";

/** What a vault's workflow calls do, faked. */
export type GatewayBinding = VaultWorkflowCalls;

/** A fake `USER_VAULT` whose every vault answers workflow calls. */
export const fakeVaults = (binding: GatewayBinding) => ({
  getByName: () => binding,
});

export const TEST_VAULT = "teak_test_user";
export const TEST_SIGNING_SECRET = "test-files-signing-secret";

export const fakeGatewayEnv = {
  FILES_BASE: "https://files.teakvault.com",
  FILES_SIGNING_SECRET: TEST_SIGNING_SECRET,
};

export interface FakeCall {
  args: Record<string, unknown>;
  /** The batch the call ran in, counted from 1. */
  batch?: number;
  guard?: WorkflowRpcGuard;
  kind: string;
  name: string;
}

export type FakeHandler = (
  args: Record<string, unknown>,
  call: FakeCall
) => unknown | Promise<unknown>;

/** A function's refusal, carrying a code as a `ReadError` does. */
export class FakeGatewayError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

/** What the vault throws for a refusal, as it crosses RPC. */
const refusal = (error: unknown, index?: number) =>
  error instanceof VaultCallError
    ? error
    : new VaultCallError(errorMessage(error), {
        ...(error instanceof FakeGatewayError && error.code
          ? { code: error.code }
          : {}),
        index,
      });

const ports = WORKFLOW_PORTS as Record<
  string,
  { guarded?: MutationPort["guarded"]; kind: string }
>;

/** The real ports' refusals that come before any handler runs. */
const refused = (
  name: string,
  guard: WorkflowRpcGuard | undefined,
  args: unknown
) => {
  const fn = ports[name];
  if (!fn) {
    return new VaultCallError(`Unknown workflow function ${name}`, {});
  }
  const guarded =
    typeof fn.guarded === "function" ? fn.guarded(args) : fn.guarded === true;
  if (fn.kind === "mutation" && !guard && guarded) {
    return new VaultCallError(`${name} needs the run's guard`, {});
  }
  return null;
};

/**
 * The vault's workflow calls for tests: answers single calls and batches
 * from `handlers`, keeps every op it ran in `calls` (a batch's guard on each
 * of its mutations, as the real vault checks it for them), and counts the
 * vault calls in `requests`. `binding` is what a vault's stub answers
 * (`fakeVaults` turns it into a `USER_VAULT`).
 */
export const createFakeGateway = (handlers: Record<string, FakeHandler>) => {
  const calls: FakeCall[] = [];
  const requests: string[] = [];
  const vaults: string[] = [];
  const run = async (call: FakeCall): Promise<unknown> => {
    calls.push(call);
    const handler = handlers[call.name];
    if (!handler) {
      throw new Error(`fake gateway: no handler for ${call.name}`);
    }
    return (await handler(call.args, call)) ?? null;
  };
  const binding: GatewayBinding = {
    workflowCall: async (vault, name, args, guard) => {
      vaults.push(vault);
      const refusedCall = refused(name, guard, args);
      if (refusedCall) {
        throw refusedCall;
      }
      requests.push(name);
      try {
        return await run({
          args: args as Record<string, unknown>,
          ...(guard ? { guard } : {}),
          kind: ports[name]?.kind ?? "unknown",
          name,
        });
      } catch (error) {
        throw refusal(error);
      }
    },
    workflowBatch: async (vault, ops: PortOp[], guard) => {
      vaults.push(vault);
      for (const [index, op] of ops.entries()) {
        const refusedOp = refused(op.name, guard, op.args);
        if (refusedOp) {
          throw refusal(refusedOp, index);
        }
      }
      requests.push(`batch(${ops.map((op) => op.name).join(",")})`);
      const batch = requests.length;
      const values: unknown[] = [];
      for (const [index, op] of ops.entries()) {
        const kind = ports[op.name]?.kind ?? "unknown";
        try {
          values.push(
            await run({
              args: op.args as Record<string, unknown>,
              batch,
              ...(guard && kind === "mutation" ? { guard } : {}),
              kind,
              name: op.name,
            })
          );
        } catch (error) {
          throw refusal(error, index);
        }
      }
      return values;
    },
  };
  return {
    binding,
    calls,
    callsTo: (name: string) => calls.filter((entry) => entry.name === name),
    requests,
    vaults,
  };
};
