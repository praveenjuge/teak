import type {
  WorkflowRpcBatchRequest,
  WorkflowRpcRequest,
  WorkflowRpcResponse,
} from "@teak/files-protocol";
import { fromWireJson, toWireJson, type Value } from "@teak/shared/wireValue";
import {
  isWorkflowRpcFunction,
  requiresWorkflowRpcGuard,
} from "@teak/shared/workflows/rpcAllowlist";
import { errorMessage } from "../errors";

/** What a vault's `serveGateway` does, faked. */
export interface GatewayBinding {
  call: (vault: string, payload: unknown) => Promise<WorkflowRpcResponse>;
}

/** A fake `USER_VAULT` whose every vault answers gateway calls with `call`. */
export const fakeVaults = (call: GatewayBinding["call"]) => ({
  getByName: () => ({ serveGateway: call }),
});

export const TEST_VAULT = "teak_test_user";
export const TEST_SIGNING_SECRET = "test-files-signing-secret";

export const fakeGatewayEnv = {
  FILES_BASE: "https://files.teakvault.com",
  FILES_SIGNING_SECRET: TEST_SIGNING_SECRET,
};

export type FakeHandler = (
  args: Record<string, unknown>,
  request: WorkflowRpcRequest
) => unknown | Promise<unknown>;

/** A function's refusal, carrying a code as an `AppError` does. */
export class FakeGatewayError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

const refusal = (error: unknown, index?: number): WorkflowRpcResponse => ({
  error: {
    ...(error instanceof FakeGatewayError && error.code
      ? { code: error.code }
      : {}),
    ...(index === undefined ? {} : { index }),
    message: errorMessage(error),
  },
  ok: false,
});

/**
 * The backend's workflow gateway for tests: answers single calls and batches
 * from `handlers`, keeps every op it ran in `calls` (a batch's guard on each
 * of its mutations, as the real gateway checks it for them), and counts the
 * gateway calls in `requests`. `binding.call` answers what a vault's
 * `serveGateway` would (`fakeVaults` turns it into a `USER_VAULT`).
 */
export const createFakeGateway = (handlers: Record<string, FakeHandler>) => {
  const calls: Array<{
    args: Record<string, unknown>;
    batch?: number;
    guard?: WorkflowRpcRequest["guard"];
    kind: string;
    name: string;
  }> = [];
  const requests: string[] = [];
  const vaults: string[] = [];
  const refused = (name: string, guarded: boolean, rawArgs: unknown) => {
    if (!isWorkflowRpcFunction(name)) {
      return refusal(new Error(`Unknown workflow function ${name}`));
    }
    if (!guarded && requiresWorkflowRpcGuard(name, rawArgs)) {
      return refusal(new Error(`${name} needs the run's guard`));
    }
    return null;
  };
  const run = async (
    request: WorkflowRpcRequest,
    batch?: number
  ): Promise<unknown> => {
    const args = fromWireJson(request.args as never) as Record<string, unknown>;
    calls.push({
      args,
      ...(batch === undefined ? {} : { batch }),
      ...(request.guard ? { guard: request.guard } : {}),
      kind: request.kind,
      name: request.name,
    });
    const handler = handlers[request.name];
    if (!handler) {
      throw new Error(`fake gateway: no handler for ${request.name}`);
    }
    return await handler(args, request);
  };
  const call = async (
    vault: string,
    payload: unknown
  ): Promise<WorkflowRpcResponse> => {
    vaults.push(vault);
    const body = payload as WorkflowRpcBatchRequest | WorkflowRpcRequest;
    if (body.kind === "batch") {
      for (const op of body.ops) {
        const refusedOp = refused(op.name, Boolean(body.guard), op.args);
        if (refusedOp) {
          return refusedOp;
        }
      }
      requests.push(`batch(${body.ops.map((op) => op.name).join(",")})`);
      const batch = requests.length;
      const values: unknown[] = [];
      for (const [index, op] of body.ops.entries()) {
        try {
          values.push(
            await run(
              {
                ...op,
                ...(body.guard && op.kind === "mutation"
                  ? { guard: body.guard }
                  : {}),
              },
              batch
            )
          );
        } catch (error) {
          return refusal(error, index);
        }
      }
      return {
        ok: true,
        value: values.map((value) => toWireJson((value ?? null) as Value)),
      };
    }
    const refusedCall = refused(body.name, Boolean(body.guard), body.args);
    if (refusedCall) {
      return refusedCall;
    }
    requests.push(body.name);
    try {
      const value = await run(body);
      return { ok: true, value: toWireJson((value ?? null) as Value) };
    } catch (error) {
      return refusal(error);
    }
  };
  const binding: GatewayBinding = { call };
  return {
    binding,
    calls,
    callsTo: (name: string) => calls.filter((entry) => entry.name === name),
    requests,
    vaults,
  };
};
