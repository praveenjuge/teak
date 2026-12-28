import { Effect } from "effect";
import { AiUsage } from "../ai/aiUsage";
import { gatedEnv } from "../deletionGate/deletionGate";
import type { FilesOp, FilesOpParams, FilesOpResult } from "../ops/ops";
import { type FilesOpsEnv, OpReportFailed, opRun } from "../ops/ops";
import {
  asFilesOpError,
  type FilesErrorCode,
  type FilesOpError,
  type FilesOpOutcome,
  opOutcome,
} from "../protocol";
import { readText, settings } from "../services/config";

export interface FilesOpCall<Op extends FilesOp> {
  declineCodes?: readonly FilesErrorCode[];
  op: Op;
  params: FilesOpParams<Op>;
}

export type FilesOpRunner = <Op extends FilesOp>(
  spec: FilesOpCall<Op>
) => Effect.Effect<
  FilesOpOutcome<FilesOpResult<Op>>,
  FilesOpError | OpReportFailed
>;

export const filesOp = <Op extends FilesOp>(
  env: FilesOpsEnv,
  spec: FilesOpCall<Op>
): Effect.Effect<
  FilesOpOutcome<FilesOpResult<Op>>,
  FilesOpError | OpReportFailed
> =>
  Effect.flatMap(AiUsage, (usage) =>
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

/** What an op's failure was, without the wrapper for one no op declared. */
export const filesOpCause = (error: FilesOpError | OpReportFailed): unknown =>
  error instanceof OpReportFailed ? error.cause : error;

export const isRetryableFilesError = (error: unknown): boolean =>
  asFilesOpError(error)?.retryable === true;
