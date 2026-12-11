import { Data, Effect } from "effect";
import type { FilesAiGenerationFacts, FilesErrorCode } from "./protocol";
import { baseObservabilityLayer } from "./services/observability";

/**
 * Every way an op can fail on purpose, and the code each one gets. An op
 * fails with `OpFailure` (or one of its named subclasses), thrown from async
 * code or as the error of an Effect; anything else is an internal error,
 * reported and answered as INTERNAL.
 */
const OP_FAILURES = {
  ai_capacity: { code: "AI_CAPACITY", retryable: false },
  ai_invalid_output: {
    code: "AI_INVALID_OUTPUT",
    retryable: true,
  },
  archive_parse_failed: {
    code: "INVALID_INPUT",
    retryable: false,
  },
  browser_unavailable: {
    code: "RENDERER_UNAVAILABLE",
    retryable: true,
  },
  entry_too_large: {
    code: "PAYLOAD_TOO_LARGE",
    retryable: false,
  },
  image_dimensions_missing: {
    code: "UNSUPPORTED",
    retryable: false,
  },
  image_dimensions_too_large: {
    code: "UNSUPPORTED",
    retryable: false,
  },
  image_transform_failed: {
    code: "UNSUPPORTED",
    retryable: false,
  },
  invalid_input: { code: "INVALID_INPUT", retryable: false },
  not_an_image: { code: "UNSUPPORTED", retryable: false },
  renderer_declined: { code: "UNSUPPORTED", retryable: false },
  source_changed: { code: "CONFLICT", retryable: false },
  source_not_found: { code: "NOT_FOUND", retryable: false },
  source_too_large: {
    code: "PAYLOAD_TOO_LARGE",
    retryable: false,
  },
  vector_rate_limited: { code: "RATE_LIMITED", retryable: true },
} as const satisfies Record<
  string,
  { code: FilesErrorCode; retryable: boolean }
>;

export type OpFailureCode = keyof typeof OP_FAILURES;
export type OpFailureAnswer = (typeof OP_FAILURES)[OpFailureCode];

export interface OpFailureOptions extends ErrorOptions {
  /** What the AI call had done when it failed, for the caller's telemetry. */
  aiFacts?: FilesAiGenerationFacts;
  /** The answer's message; the code when left out. */
  message?: string;
}

/**
 * An op's failure on purpose, as an Effect tagged error: `Effect.catchTag(
 * "OpFailure", ...)` handles it, `yield*` fails with it, and it is still an
 * `Error` that async code throws and `instanceof` checks.
 */
export class OpFailure extends Data.TaggedError("OpFailure")<{
  readonly aiFacts?: FilesAiGenerationFacts;
  readonly cause?: unknown;
  readonly code: OpFailureCode;
  readonly message: string;
}> {
  constructor(code: OpFailureCode, options: OpFailureOptions = {}) {
    const { aiFacts, cause, message } = options;
    super({
      code,
      message: message ?? code,
      ...(aiFacts ? { aiFacts } : {}),
      ...(cause === undefined ? {} : { cause }),
    });
  }

  /** The code and retry flag the caller gets, from `OP_FAILURES`. */
  get answer(): OpFailureAnswer {
    return OP_FAILURES[this.code];
  }
}

/**
 * Anything an op threw or failed with that isn't an `OpFailure`: a bug or a
 * binding's own error. The op answers INTERNAL and reports `cause`.
 */
export class OpInternal extends Data.TaggedError("OpInternal")<{
  readonly cause: unknown;
}> {}

/**
 * Runs an op's Effect from async code. An OpFailure is thrown as it is and
 * any other failure as its `cause`: what the code threw before it was an
 * Effect, so callers and `runOp` see no change.
 */
export const runOpEffect = <A>(
  effect: Effect.Effect<A, OpFailure | { readonly cause: unknown }>
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.mapError((error) =>
        error instanceof OpFailure ? error : error.cause
      ),
      Effect.provide(baseObservabilityLayer)
    )
  );

/** Sorts whatever an op threw into the two ways it can fail. */
export const opError = (error: unknown): OpFailure | OpInternal =>
  error instanceof OpFailure ? error : new OpInternal({ cause: error });

/** Parameters an op refuses; it answers INVALID_INPUT with the message. */
export class InvalidOpInput extends OpFailure {
  constructor(message: `invalid_${string}`, options?: ErrorOptions) {
    super("invalid_input", { ...options, message });
  }
}
