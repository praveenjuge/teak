import { Effect, Schedule } from "effect";
import { AiUsage } from "../ai/aiUsage";
import { errorMessage } from "../errors";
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

/**
 * Asks again while every renderer is on another file, as when several videos
 * are saved at once: about 2, 4 and 8 seconds later, spread out so the cards
 * waiting don't all ask together again. A renderer that timed out isn't asked:
 * that could hold the card for minutes.
 */
export const whileRendererBusy = <A, E, R>(
  op: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  op.pipe(
    Effect.retry({
      schedule: Schedule.exponential("2 seconds").pipe(Schedule.jittered),
      times: 3,
      while: (error) =>
        errorMessage(error).includes("renderer_unavailable:busy"),
    })
  );
