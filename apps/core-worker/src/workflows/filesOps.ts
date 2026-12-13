import { Effect } from "effect";
import { aiUsageNow } from "../ai/aiUsage";
import { gatedEnv } from "../deletionGate";
import type { FilesOp, FilesOpParams, FilesOpResult } from "../ops";
import { type FilesOpsEnv, OpReportFailed, opRun } from "../ops";
import {
  asFilesOpError,
  type FilesErrorCode,
  type FilesOpError,
  type FilesOpOutcome,
  opOutcome,
} from "../protocol";
import { readText, settings } from "../services/config";
import { runObserved } from "../services/observability";

export interface FilesOpCall<Op extends FilesOp> {
  declineCodes?: readonly FilesErrorCode[];
  op: Op;
  params: FilesOpParams<Op>;
}

export type OpCaller = <Op extends FilesOp>(
  spec: FilesOpCall<Op>
) => Promise<FilesOpOutcome<FilesOpResult<Op>>>;

export type FilesOpRunner = <Op extends FilesOp>(
  spec: FilesOpCall<Op>
) => Effect.Effect<
  FilesOpOutcome<FilesOpResult<Op>>,
  FilesOpError | OpReportFailed
>;

export const opRunnerOf =
  (ops: OpCaller): FilesOpRunner =>
  (spec) =>
    Effect.tryPromise({
      try: () => ops(spec),
      catch: (cause) => asFilesOpError(cause) ?? new OpReportFailed({ cause }),
    });

export const filesOp = <Op extends FilesOp>(
  env: FilesOpsEnv,
  spec: FilesOpCall<Op>
): Effect.Effect<
  FilesOpOutcome<FilesOpResult<Op>>,
  FilesOpError | OpReportFailed
> =>
  Effect.flatMap(aiUsageNow, (usage) =>
    opOutcome(
      opRun(
        gatedEnv(env),
        spec.op,
        usage ? { ...spec.params, aiUsage: usage } : spec.params,
        { origin: readText(env, settings.filesBase) }
      ),
      spec.declineCodes
    )
  );

export const callFilesOp = <Op extends FilesOp>(
  env: FilesOpsEnv,
  spec: FilesOpCall<Op>
): Promise<FilesOpOutcome<FilesOpResult<Op>>> =>
  runObserved(
    filesOp(env, spec).pipe(
      Effect.mapError((error) =>
        error instanceof OpReportFailed ? error.cause : error
      )
    )
  );

export const isRetryableFilesError = (error: unknown): boolean =>
  asFilesOpError(error)?.retryable === true;
