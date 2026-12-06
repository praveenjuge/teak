import type {
  FilesAiGenerationFacts,
  FilesErrorCode,
} from "@teak/files-protocol";

/**
 * Every way an op can fail on purpose, and the code each one gets. An op
 * throws `OpFailure` (or one of its named subclasses); anything else is an
 * internal error, reported and thrown as INTERNAL.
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

export class OpFailure extends Error {
  readonly aiFacts?: FilesAiGenerationFacts;
  readonly code: OpFailureCode;

  constructor(code: OpFailureCode, options: OpFailureOptions = {}) {
    const { aiFacts, message, ...errorOptions } = options;
    super(message ?? code, errorOptions);
    this.code = code;
    if (aiFacts) {
      this.aiFacts = aiFacts;
    }
  }

  get answer(): OpFailureAnswer {
    return OP_FAILURES[this.code];
  }
}

/** Parameters an op refuses; it answers INVALID_INPUT with the message. */
export class InvalidOpInput extends OpFailure {
  constructor(message: `invalid_${string}`, options?: ErrorOptions) {
    super("invalid_input", { ...options, message });
  }
}
