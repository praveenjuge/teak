import { createBackend } from "../workflows/backend";
import type { BackgroundEnv, Steps, WorkflowRun } from "../workflows/runtime";
import { createFakeStep } from "./fakeStep";
import {
  createFakeVault,
  type FakeHandler,
  fakeVaultEnv,
  fakeVaults,
  TEST_VAULT,
  type VaultBinding,
} from "./fakeVault";
import { FakeBucket } from "./testsupport";

/** Wraps the fake vault's calls, to fail or delay some of them. */
export type WrapVault = (binding: VaultBinding) => VaultBinding;

export const createTestRun = <Params>(
  params: Params,
  options: {
    env?: Partial<BackgroundEnv>;
    handlers?: Record<string, FakeHandler>;
    instanceId?: string;
    step?: ReturnType<typeof createFakeStep>;
    wrapVault?: WrapVault;
  } = {}
) => {
  const bucket = new FakeBucket();
  const fake = createFakeVault({
    completeDispatch: () => null,
    ...options.handlers,
  });
  const binding: VaultBinding = options.wrapVault
    ? options.wrapVault(fake.binding)
    : fake.binding;
  const env = {
    ...fakeVaultEnv,
    BUCKET: bucket as unknown as R2Bucket,
    USER_VAULT: fakeVaults(binding),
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
    backend: createBackend(
      { USER_VAULT: fakeVaults(binding) },
      { vault: TEST_VAULT }
    ),
    run,
    steps,
  };
};

export const completionReports = (
  callsTo: ReturnType<typeof createTestRun>["callsTo"]
) => callsTo("completeDispatch").map((call) => call.args.status as string);
