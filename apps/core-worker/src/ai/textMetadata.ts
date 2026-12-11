import { Data, Effect } from "effect";
import { errorMessage } from "../errors";
import { InvalidOpInput, OpFailure } from "../opFailure";
import type { FilesOpsEnv } from "../ops";
import {
  type FilesAiGenerationFacts,
  type FilesTextMetadataOpResult,
  LINK_ANALYSIS_SYSTEM_PROMPT,
  MAX_AI_METADATA_INPUT_CHARS,
  MAX_AI_METADATA_OUTPUT_TOKENS,
  MAX_AI_METADATA_VALIDATION_RETRIES,
  parseTextMetadata,
  TEXT_ANALYSIS_SYSTEM_PROMPT,
  TEXT_METADATA_MODEL_ID,
  validationRetryPrompt,
} from "../protocol";
import { runObserved } from "../services/observability";
import { workersAi, workersAiThrown } from "./workersAi";

/** Provider errors can echo the request, so this one carries none of theirs. */
export class WorkersAiProviderFailed extends Data.TaggedError(
  "WorkersAiProviderFailed"
)<{ readonly message: string }> {
  constructor() {
    super({ message: "workers_ai_provider_failed" });
  }
}

const invalidOutput = (aiFacts: FilesAiGenerationFacts): OpFailure =>
  new OpFailure("ai_invalid_output", {
    aiFacts,
    message: "workers_ai_invalid_metadata_output",
  });

const VALIDATION_ERROR =
  /failed to validate json|failed_generation|no (?:object|output) generated|response did not match schema|type validation failed/iu;

const responseText = (response: unknown): string | null => {
  if (typeof response === "string") {
    return response;
  }
  if (!response || typeof response !== "object") {
    return null;
  }
  const value = response as {
    response?: unknown;
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const content = value.choices?.[0]?.message?.content ?? value.response;
  return typeof content === "string" ? content : null;
};

const addUsage = (facts: FilesAiGenerationFacts, response: unknown): void => {
  if (!(response && typeof response === "object" && "usage" in response)) {
    return;
  }
  const usage = (
    response as {
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
    }
  ).usage;
  if (!usage || typeof usage !== "object") {
    return;
  }
  for (const [source, destination] of [
    ["prompt_tokens", "inputTokens"],
    ["completion_tokens", "outputTokens"],
  ] as const) {
    const value = usage[source];
    if (
      typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0
    ) {
      facts.usage ??= {};
      facts.usage[destination] = (facts.usage[destination] ?? 0) + value;
    }
  }
};

/** Workers AI couldn't produce output that passes the metadata schema. */
class OutputRejected extends Data.TaggedError("OutputRejected") {}

/**
 * Text or link metadata, as an Effect whose failures are typed: an
 * `OpFailure` (bad params, AI_CAPACITY, AI_INVALID_OUTPUT once the
 * validation retries run out) or `WorkersAiProviderFailed` for anything else
 * Workers AI threw, which the op answers as INTERNAL.
 */
export const generateTextMetadata = (
  env: FilesOpsEnv,
  op: "generate-text-metadata" | "generate-link-metadata",
  params: Record<string, unknown>
): Effect.Effect<
  FilesTextMetadataOpResult,
  OpFailure | WorkersAiProviderFailed
> =>
  Effect.gen(function* () {
    const prompt = params.prompt;
    if (
      typeof prompt !== "string" ||
      !prompt ||
      prompt.length > MAX_AI_METADATA_INPUT_CHARS ||
      Object.keys(params).some((key) => key !== "prompt")
    ) {
      return yield* new InvalidOpInput("invalid_metadata_params");
    }
    const system =
      op === "generate-text-metadata"
        ? TEXT_ANALYSIS_SYSTEM_PROMPT
        : LINK_ANALYSIS_SYSTEM_PROMPT;
    const facts: FilesAiGenerationFacts = { validationRetryCount: 0 };
    const attempt = (count: number) =>
      Effect.gen(function* () {
        facts.validationRetryCount = count;
        const response = yield* workersAi(env, {
          aiFacts: facts,
          capacityRetries: 0,
          functionId:
            op === "generate-text-metadata"
              ? "teak.ai.metadata.text"
              : "teak.ai.metadata.link",
          input: {
            max_tokens: MAX_AI_METADATA_OUTPUT_TOKENS,
            messages: [
              { role: "system", content: system },
              {
                role: "user",
                content: validationRetryPrompt(prompt, count),
              },
            ],
            response_format: { type: "json_object" },
            // Gemma 4 thinks by default, and its reasoning shares max_tokens.
            chat_template_kwargs: { enable_thinking: false },
          },
          model: TEXT_METADATA_MODEL_ID,
        }).pipe(
          Effect.mapError((error) => {
            const thrown = workersAiThrown(error, facts);
            if (thrown instanceof OpFailure) {
              return thrown;
            }
            return VALIDATION_ERROR.test(errorMessage(thrown))
              ? new OutputRejected()
              : new WorkersAiProviderFailed();
          })
        );
        addUsage(facts, response);
        const raw = responseText(response);
        const result =
          raw === null || raw.length > 64 * 1024
            ? null
            : parseTextMetadata(raw);
        if (!result) {
          return yield* new OutputRejected();
        }
        return { ...result, ...facts };
      });
    let count = 0;
    while (true) {
      const outcome = yield* attempt(count).pipe(
        Effect.catchTag("OutputRejected", () => Effect.succeed(null))
      );
      if (outcome) {
        return outcome;
      }
      if (count >= MAX_AI_METADATA_VALIDATION_RETRIES) {
        return yield* invalidOutput(facts);
      }
      count += 1;
    }
  });

/** `generateTextMetadata` for `runOp`, which throws what the Effect fails with. */
export const generateTextMetadataForOp = (
  env: FilesOpsEnv,
  op: "generate-text-metadata" | "generate-link-metadata",
  params: Record<string, unknown>
): Promise<FilesTextMetadataOpResult> =>
  runObserved(generateTextMetadata(env, op, params));
