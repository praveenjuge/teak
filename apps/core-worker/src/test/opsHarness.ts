import {
  asFilesOpError,
  type FilesAiGenerationFacts,
  type FilesErrorCode,
  FilesOpError,
} from "@teak/files-protocol";
import type { FilesOp } from "../opSpecs";
import { type FilesOpsEnv, runOp as runWorkerOp } from "../ops";

export const TEST_SECRET = "test-secret";
export const TEST_ORIGIN = "https://files.teakvault.com";

/** An op's result, or the `FilesOpError` it threw, flattened for asserts. */
export interface OpTestResult {
  body: {
    data?: any;
    error?: {
      aiFacts?: FilesAiGenerationFacts;
      code: FilesErrorCode;
      /** The failure's detail, without its code. */
      message: string;
      retryable: boolean;
    };
    ok: boolean;
  };
  /** `"ok"`, or the failure's code. */
  outcome: "ok" | FilesErrorCode;
}

const settle = async (run: () => Promise<unknown>): Promise<OpTestResult> => {
  try {
    return { body: { data: await run(), ok: true }, outcome: "ok" };
  } catch (error) {
    const failure = asFilesOpError(error);
    if (!failure) {
      throw error;
    }
    return {
      body: {
        error: {
          ...(failure.aiFacts ? { aiFacts: failure.aiFacts } : {}),
          code: failure.code,
          message: failure.detail,
          retryable: failure.retryable,
        },
        ok: false,
      },
      outcome: failure.code,
    };
  }
};

/** Runs an op in process, the way the Worker's workflows and queues do. */
export const runOp = (
  env: Partial<FilesOpsEnv>,
  op: FilesOp | (string & {}),
  params: Record<string, unknown>,
  origin = TEST_ORIGIN
): Promise<OpTestResult> =>
  settle(() =>
    runWorkerOp(
      { FILES_SIGNING_SECRET: TEST_SECRET, ...env } as FilesOpsEnv,
      op as FilesOp,
      params as never,
      { origin }
    )
  );

/** An op for `handleOp`. */
export interface OpCall {
  op: FilesOp | (string & {});
  params: unknown;
}

export const opCall = (op: OpCall["op"], params: unknown): OpCall => ({
  op,
  params,
});

/** Runs an op in process with an execution context. */
export const handleOp = async (
  call: OpCall | Promise<OpCall>,
  env: FilesOpsEnv,
  ctx?: Pick<ExecutionContext, "waitUntil">
): Promise<OpTestResult> => {
  const { op, params } = await call;
  return await settle(() =>
    runWorkerOp(env, op as FilesOp, params as never, {
      ctx,
      origin: TEST_ORIGIN,
    })
  );
};

/** An op failure as an op throws it. */
export const opError = (
  code: FilesErrorCode,
  { retryable = false } = {}
): FilesOpError => new FilesOpError({ code, retryable });
