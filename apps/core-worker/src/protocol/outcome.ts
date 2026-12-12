import { Data, Effect } from "effect";
import {
  type FilesAiGenerationFacts,
  readFilesAiGenerationFacts,
} from "./metadata";
import type { FilesErrorCode } from "./ops";

/** Codes every caller takes as "the op can't do this" rather than a failure. */
export const FILES_DECLINE_CODES = [
  "NOT_FOUND",
  "PAYLOAD_TOO_LARGE",
  "UNSUPPORTED",
] as const satisfies readonly FilesErrorCode[];

/**
 * An op either answers or declines; anything else throws `FilesOpError`, so
 * the caller's retries apply.
 */
export type FilesOpOutcome<T> =
  | { data: T; kind: "ok" }
  | { code: FilesErrorCode; kind: "declined"; message: string };

const FILES_ERROR_CODES: ReadonlySet<string> = new Set<FilesErrorCode>([
  "AI_CAPACITY",
  "AI_INVALID_OUTPUT",
  "AUTH_EXPIRED",
  "AUTH_INVALID",
  "CONFLICT",
  "INTERNAL",
  "INVALID_INPUT",
  "NOT_FOUND",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "RENDERER_UNAVAILABLE",
  "UNSUPPORTED",
]);

const isFilesErrorCode = (value: unknown): value is FilesErrorCode =>
  typeof value === "string" && FILES_ERROR_CODES.has(value);

/**
 * An op that failed on purpose (or INTERNAL for anything unexpected). It
 * crosses RPC with its fields; a workflow step keeps only an error's name
 * and message, so the message starts with the code, where
 * `filesOpErrorCode` reads it back.
 */
export class FilesOpError extends Data.TaggedError("FilesOpError")<{
  readonly aiFacts?: FilesAiGenerationFacts;
  readonly code: FilesErrorCode;
  /** What failed, without the code. */
  readonly detail: string;
  readonly message: string;
  readonly retryable: boolean;
}> {
  constructor({
    aiFacts,
    code,
    detail,
    retryable,
  }: {
    aiFacts?: FilesAiGenerationFacts | null;
    code: FilesErrorCode;
    detail?: string;
    retryable: boolean;
  }) {
    super({
      code,
      detail: detail || code,
      message: detail && detail !== code ? `${code}: ${detail}` : code,
      retryable,
      ...(aiFacts ? { aiFacts } : {}),
    });
  }
}

/**
 * The op error an error is, also after it crossed RPC (which keeps its
 * fields but not its class); null for any other error.
 */
export const asFilesOpError = (error: unknown): FilesOpError | null => {
  if (error instanceof FilesOpError) {
    return error;
  }
  if (!(error instanceof Error) || error.name !== "FilesOpError") {
    return null;
  }
  const { aiFacts, code, detail, retryable } = error as Error &
    Record<string, unknown>;
  if (!isFilesErrorCode(code)) {
    return null;
  }
  return new FilesOpError({
    aiFacts: readFilesAiGenerationFacts(aiFacts),
    code,
    detail: typeof detail === "string" ? detail : undefined,
    retryable: retryable !== false,
  });
};

// `files_worker_error:<CODE>:` is how errors read before Dec 2026; a run
// still holding one in its history reads the same.
const ERROR_CODE =
  /^(?:NonRetryableError: )?([A-Z_]+)(?::|$)|files_worker_error:([A-Z_]+):/u;

/** The op error code an error carries, even after it crossed a step. */
export const filesOpErrorCode = (error: unknown): FilesErrorCode | null => {
  const failure = asFilesOpError(error);
  if (failure) {
    return failure.code;
  }
  const message = error instanceof Error ? error.message : String(error);
  const match = ERROR_CODE.exec(message);
  const code = match?.[1] ?? match?.[2];
  return isFilesErrorCode(code) ? code : null;
};

/**
 * Runs an op and turns a decline (`FILES_DECLINE_CODES` or the caller's
 * own) into its outcome; every other failure throws.
 */
const isDeclined = (
  code: FilesErrorCode,
  declineCodes: readonly FilesErrorCode[]
): boolean =>
  (FILES_DECLINE_CODES as readonly FilesErrorCode[]).includes(code) ||
  declineCodes.includes(code);

const declined = (failure: FilesOpError) => ({
  code: failure.code,
  kind: "declined" as const,
  message: failure.detail.slice(0, 200),
});

/**
 * An op's Effect as an outcome: a decline code answers `declined`, and any
 * other `FilesOpError` stays the failure.
 */
export const opOutcome = <T, E>(
  effect: Effect.Effect<T, FilesOpError | E>,
  declineCodes: readonly FilesErrorCode[] = []
): Effect.Effect<FilesOpOutcome<T>, FilesOpError | E> =>
  effect.pipe(
    Effect.map((data): FilesOpOutcome<T> => ({ data, kind: "ok" })),
    Effect.catchIf(
      (error): error is FilesOpError =>
        error instanceof FilesOpError && isDeclined(error.code, declineCodes),
      (failure) => Effect.succeed(declined(failure))
    )
  );

class OperationRejected extends Data.TaggedError("OperationRejected")<{
  cause: unknown;
}> {}
export const filesOpOutcome = <T>(
  run: () => Promise<T>,
  declineCodes: readonly FilesErrorCode[] = []
): Promise<FilesOpOutcome<T>> =>
  Effect.runPromise(
    opOutcome(
      Effect.tryPromise({
        try: run,
        catch: (cause) =>
          asFilesOpError(cause) ?? new OperationRejected({ cause }),
      }),
      declineCodes
    ).pipe(
      Effect.mapError((error) =>
        error instanceof OperationRejected ? error.cause : error
      )
    )
  );

/**
 * Codes a later try may clear: a busy or rate-limited provider, or AI output
 * that failed validation this time.
 */
export const FILES_TRANSIENT_ERROR_CODES = [
  "AI_CAPACITY",
  "AI_INVALID_OUTPUT",
  "RATE_LIMITED",
] as const satisfies readonly FilesErrorCode[];

export const isTransientFilesOpCode = (code: FilesErrorCode): boolean =>
  (FILES_TRANSIENT_ERROR_CODES as readonly FilesErrorCode[]).includes(code);
