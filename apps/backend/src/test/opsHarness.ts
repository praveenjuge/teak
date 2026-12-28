import { Effect } from "effect";
import type { FilesOp } from "../ops/ops";
import { type FilesOpsEnv, type OpReportFailed, opRun } from "../ops/ops";
import {
  type FilesAiGenerationFacts,
  type FilesErrorCode,
  FilesOpError,
} from "../protocol";
import { runObserved } from "../services/observability";

export const TEST_SECRET = "test-secret";
export const TEST_ORIGIN = "https://files.teakvault.com";

export interface OpTestResult {
  body: {
    data?: any;
    error?: {
      aiFacts?: FilesAiGenerationFacts;
      code: FilesErrorCode;
      message: string;
      retryable: boolean;
    };
    ok: boolean;
  };
  outcome: "ok" | FilesErrorCode;
}

const settle = (
  run: Effect.Effect<unknown, FilesOpError | OpReportFailed>
): Effect.Effect<OpTestResult> =>
  run.pipe(
    Effect.catchTag("OpReportFailed", (error) => Effect.die(error.cause)),
    Effect.match({
      onSuccess: (data): OpTestResult => ({
        body: { data, ok: true },
        outcome: "ok",
      }),
      onFailure: (failure): OpTestResult => ({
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
      }),
    })
  );

export const runOp = (
  env: Partial<FilesOpsEnv>,
  op: FilesOp | (string & {}),
  params: Record<string, unknown>,
  origin = TEST_ORIGIN
): Promise<OpTestResult> =>
  runObserved(
    settle(
      opRun(
        { FILES_SIGNING_SECRET: TEST_SECRET, ...env } as FilesOpsEnv,
        op as FilesOp,
        params as never,
        { origin }
      )
    )
  );

export interface OpCall {
  op: FilesOp | (string & {});
  params: unknown;
}

export const opCall = (op: OpCall["op"], params: unknown): OpCall => ({
  op,
  params,
});

export const handleOp = (
  call: OpCall | Promise<OpCall>,
  env: FilesOpsEnv,
  ctx?: Pick<ExecutionContext, "waitUntil">
): Promise<OpTestResult> =>
  runObserved(
    Effect.gen(function* () {
      const { op, params } =
        "op" in call ? call : yield* Effect.promise(() => call);
      return yield* settle(
        opRun(env, op as FilesOp, params as never, {
          ctx,
          origin: TEST_ORIGIN,
        })
      );
    })
  );

export const opError = (
  code: FilesErrorCode,
  { retryable = false } = {}
): FilesOpError => new FilesOpError({ code, retryable });
