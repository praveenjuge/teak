import {
  asFilesOpError,
  type FilesErrorCode,
  type FilesOpOutcome,
  filesOpOutcome,
} from "@teak/files-protocol";
import { gatedEnv } from "../deletionGate";
import type { FilesOp, FilesOpParams, FilesOpResult } from "../opSpecs";
import { type FilesOpsEnv, runOp } from "../ops";

/** One op call: the op, its params, and the codes the caller takes as a no. */
export interface FilesOpCall<Op extends FilesOp> {
  declineCodes?: readonly FilesErrorCode[];
  op: Op;
  params: FilesOpParams<Op>;
}

export type OpCaller = <Op extends FilesOp>(
  spec: FilesOpCall<Op>
) => Promise<FilesOpOutcome<FilesOpResult<Op>>>;

/**
 * Runs an op in process. Its writes go through the deletion gate: the
 * Worker's entry points gate the env once, and `gatedEnv` returns that env
 * unchanged, so this covers only a caller that built its own env (tests that
 * drive a workflow's functions). The Worker's own origin is FILES_BASE;
 * without it an op that signs image URLs fails rather than sign them for
 * another deployment.
 */
export const callFilesOp = <Op extends FilesOp>(
  env: FilesOpsEnv,
  spec: FilesOpCall<Op>
): Promise<FilesOpOutcome<FilesOpResult<Op>>> =>
  filesOpOutcome(
    () =>
      runOp(gatedEnv(env), spec.op, spec.params, { origin: env.FILES_BASE }),
    spec.declineCodes
  );

/** The op said another try may work; known only inside the calling step. */
export const isRetryableFilesError = (error: unknown): boolean =>
  asFilesOpError(error)?.retryable === true;
