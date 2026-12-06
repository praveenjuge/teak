import type { WorkflowRpcResponse } from "@teak/files-protocol";
import { createWorkflowRpc } from "../workflowRpc";
import type { BackgroundEnv, Steps, WorkflowRun } from "../workflows/runtime";
import {
  createFakeGateway,
  type FakeHandler,
  fakeGatewayEnv,
  fakeVaults,
  type GatewayBinding,
  TEST_VAULT,
} from "./fakeGateway";
import { createFakeStep } from "./fakeStep";
import { FakeBucket } from "./testsupport";

/** Wraps the fake gateway's `call`, to fail or delay some of them. */
export type WrapGateway = (
  call: GatewayBinding["call"]
) => (vault: string, payload: unknown) => Promise<WorkflowRpcResponse>;

export const createTestRun = <Params>(
  params: Params,
  options: {
    env?: Partial<BackgroundEnv>;
    handlers?: Record<string, FakeHandler>;
    instanceId?: string;
    step?: ReturnType<typeof createFakeStep>;
    wrapGateway?: WrapGateway;
  } = {}
) => {
  const bucket = new FakeBucket();
  const fake = createFakeGateway({
    "workflowDispatch:complete": () => null,
    ...options.handlers,
  });
  const binding: GatewayBinding = options.wrapGateway
    ? { call: options.wrapGateway(fake.binding.call) }
    : fake.binding;
  const env = {
    ...fakeGatewayEnv,
    BUCKET: bucket as unknown as R2Bucket,
    USER_VAULT: fakeVaults(binding.call),
    ...options.env,
  } as BackgroundEnv;
  const steps = options.step ?? createFakeStep();
  const run: WorkflowRun<Params> = {
    env,
    instanceId: options.instanceId ?? "test-instance",
    params: { ...params, vault: TEST_VAULT },
    step: steps.step as Steps,
  };
  return {
    bucket,
    calls: fake.calls,
    callsTo: fake.callsTo,
    env,
    gateway: createWorkflowRpc(
      { USER_VAULT: fakeVaults(binding.call) },
      { vault: TEST_VAULT }
    ),
    run,
    steps,
  };
};

export const completionReports = (
  callsTo: ReturnType<typeof createTestRun>["callsTo"]
) =>
  callsTo("workflowDispatch:complete").map(
    (call) => call.args.status as string
  );
