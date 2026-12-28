import { Data, Effect } from "effect";
import { type AiUsageContext, withAiUsage } from "./ai/aiUsage";
import { OpFailure, opError } from "./opFailure";
import type { RawOpParams } from "./opParams";
import type { FilesOpsEnv, OpContext, OpDefinition, OpHandler } from "./ops/op";
import { RPC_OPS } from "./ops/rpcOps";
import { WORKFLOW_OPS } from "./ops/workflowOps";
import { FilesOpError } from "./protocol";
import { uuidUnsafe } from "./services/crypto";
import { runObserved } from "./services/observability";
import { reportInternalOpError } from "./telemetry";

export type { FilesOpsEnv } from "./ops/op";

export const getFilesOpObjectKey = (params: unknown): string => {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return "";
  }
  const record = params as Record<string, unknown>;
  const singleKeyParams = [
    "key",
    "sourceKey",
    "archiveKey",
    "artifactKey",
    "manifestKey",
  ];
  for (const name of singleKeyParams) {
    const value = record[name];
    if (typeof value === "string") {
      return value;
    }
  }
  return Array.isArray(record.keys) && typeof record.keys[0] === "string"
    ? record.keys[0]
    : "";
};

const opContext = ({
  origin,
  ...context
}: Omit<OpContext, "origin"> & { origin: string | undefined }): OpContext => ({
  ...context,
  origin: origin
    ? Effect.succeed(origin)
    : Effect.fail(opError(new Error("files_public_origin_not_configured"))),
});

const OPS = { ...RPC_OPS, ...WORKFLOW_OPS } as const;

export type FilesOp = keyof typeof OPS;

export type FilesOpParams<Op extends FilesOp> = Op extends unknown
  ? (typeof OPS)[Op] extends OpDefinition<infer Params, unknown>
    ? Params
    : never
  : never;

export type FilesOpResult<Op extends FilesOp> = Op extends unknown
  ? (typeof OPS)[Op] extends OpDefinition<never, infer Result>
    ? Result
    : never
  : never;

export const isFilesOp = (value: unknown): value is FilesOp =>
  typeof value === "string" && Object.hasOwn(OPS, value);

const aiUsageParam = (value: unknown): AiUsageContext | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const { userId } = value as Record<string, unknown>;
  return typeof userId === "string" && userId.length > 0 && userId.length <= 200
    ? { userId }
    : null;
};

export interface RunOpOptions {
  ctx?: Pick<ExecutionContext, "waitUntil">;
  origin: string | undefined;
}

export class OpReportFailed extends Data.TaggedError("OpReportFailed")<{
  readonly cause: unknown;
}> {}

/**
 * Runs one op and answers its result. A failure on purpose fails with
 * `FilesOpError` with the op's code; anything unexpected is logged,
 * reported and fails as a retryable INTERNAL.
 */
export const opRun = <Op extends FilesOp>(
  env: FilesOpsEnv,
  op: Op,
  params: FilesOpParams<Op>,
  { ctx, origin }: RunOpOptions
): Effect.Effect<FilesOpResult<Op>, FilesOpError | OpReportFailed> => {
  if (!isFilesOp(op)) {
    return Effect.fail(
      new FilesOpError({
        code: "UNSUPPORTED",
        detail: "unsupported_operation",
        retryable: false,
      })
    );
  }
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return Effect.fail(
      new FilesOpError({
        code: "INVALID_INPUT",
        detail: "invalid_params",
        retryable: false,
      })
    );
  }
  const requestId = uuidUnsafe();
  // Who the op's AI calls count against travels beside its params; the op
  // itself never reads it.
  const { aiUsage, ...rest } = params as RawOpParams;
  const handler = OPS[op].run as OpHandler<FilesOpResult<Op>>;
  const usage = aiUsageParam(aiUsage);
  const answer = Effect.suspend(() =>
    handler(rest, opContext({ ctx, env, origin, requestId }))
  );
  return (usage ? withAiUsage(usage)(answer) : answer).pipe(
    Effect.mapError((error) =>
      error instanceof OpFailure ? error : opError(error.cause)
    ),
    Effect.catchDefect((opDefect) => Effect.fail(opError(opDefect))),
    Effect.catchTag("OpFailure", (failure) => {
      const { code, retryable } = failure.answer;
      const failed = Effect.fail(
        new FilesOpError({
          aiFacts: failure.aiFacts,
          code,
          detail: failure.message,
          retryable,
        })
      );
      return code === "RENDERER_UNAVAILABLE"
        ? Effect.logWarning("[core-worker] renderer unavailable", {
            message: failure.message,
            op,
            requestId,
          }).pipe(Effect.andThen(failed))
        : failed;
    }),
    Effect.catchTag("OpInternal", ({ cause }) => {
      // Error objects serialize to {} in Workers logs, so log their fields.
      return Effect.logError("[core-worker] operation failed", {
        message: cause instanceof Error ? cause.message : "internal_error",
        op,
        requestId,
        stack: cause instanceof Error ? cause.stack : undefined,
      }).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: () =>
              reportInternalOpError(
                env,
                ctx,
                op,
                cause,
                getFilesOpObjectKey(rest)
              ),
            catch: (cause) => new OpReportFailed({ cause }),
          }).pipe(
            Effect.andThen(
              Effect.fail(
                new FilesOpError({
                  code: "INTERNAL",
                  detail: "internal_operation_failed",
                  retryable: true,
                })
              )
            )
          )
        )
      );
    })
  );
};

/**
 * {@link opRun} for a Promise caller: rejects with the `FilesOpError`, or
 * with the report's own error when reporting an internal failure threw.
 */
export const runOp = <Op extends FilesOp>(
  env: FilesOpsEnv,
  op: Op,
  params: FilesOpParams<Op>,
  options: RunOpOptions
): Promise<FilesOpResult<Op>> =>
  runObserved(
    opRun(env, op, params, options).pipe(
      Effect.mapError((error) =>
        error instanceof OpReportFailed ? error.cause : error
      )
    )
  );
