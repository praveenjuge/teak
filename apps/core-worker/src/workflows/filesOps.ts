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

/** One op call: the op, its params, and the codes the caller takes as a no. */
export interface FilesOpCall<Op extends FilesOp> {
  declineCodes?: readonly FilesErrorCode[];
  op: Op;
  params: FilesOpParams<Op>;
}

export type OpCaller = <Op extends FilesOp>(
  spec: FilesOpCall<Op>
) => Promise<FilesOpOutcome<FilesOpResult<Op>>>;

/** Runs an op as an Effect: a step body's `job.deps.filesOp`. */
export type FilesOpRunner = <Op extends FilesOp>(
  spec: FilesOpCall<Op>
) => Effect.Effect<
  FilesOpOutcome<FilesOpResult<Op>>,
  FilesOpError | OpReportFailed
>;

/** A Promise op caller (a test's fake) as a {@link FilesOpRunner}. */
export const opRunnerOf =
  (ops: OpCaller): FilesOpRunner =>
  (spec) =>
    Effect.tryPromise({
      try: () => ops(spec),
      catch: (cause) => asFilesOpError(cause) ?? new OpReportFailed({ cause }),
    });

/**
 * Runs an op in process. Its writes go through the deletion gate: the
 * Worker's entry points gate the env once, and `gatedEnv` returns that env
 * unchanged, so this covers only a caller that built its own env (tests that
 * drive a workflow's functions). The Worker's own origin is FILES_BASE;
 * without it an op that signs image URLs fails rather than sign them for
 * another deployment.
 */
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
        // Whose AI calls the op makes travels beside its params.
        usage ? { ...spec.params, aiUsage: usage } : spec.params,
        { origin: readText(env, settings.filesBase) }
      ),
      spec.declineCodes
    )
  );

/** {@link filesOp} for a Promise caller, a workflow step's `deps.filesOp`. */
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

/** The op said another try may work; known only inside the calling step. */
export const isRetryableFilesError = (error: unknown): boolean =>
  asFilesOpError(error)?.retryable === true;
