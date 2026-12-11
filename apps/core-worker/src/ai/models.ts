import { CloudflareClient } from "@effect/ai-cloudflare/CloudflareClient";
import * as CloudflareSchema from "@effect/ai-cloudflare/CloudflareSchema";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import {
  AiError,
  EmbeddingModel,
  LanguageModel,
  Model,
  type Prompt,
  type Response,
} from "effect/ai";
import { HttpClient } from "effect/http";
import { errorMessage } from "../errors";
import type { FilesAiGenerationFacts } from "../protocol";
import type { AiUsageContext } from "./aiUsage";
import { WorkersAi, type WorkersAiError } from "./workersAi";

// Workers AI behind Effect's provider-neutral AI services (effect/ai):
// `LanguageModel` for Gemma's chat and vision calls and `EmbeddingModel`
// for EmbeddingGemma. Each runs through the `WorkersAi` service, so the AI
// Gateway, its retries, usage metadata and spans stay as they were.
//
// A failed call fails with an `AiError`. Its reason keeps the `WorkersAi`
// failure it came from (`workersAiFailureOf`), so ops still answer busy or
// broken as AI_CAPACITY and anything else as Workers AI threw it.

/** Who a call is for and what else it sends: read by every model call. */
export interface WorkersAiCallOptions {
  /** The facts an AI_CAPACITY failure carries (validation retries, usage). */
  readonly aiFacts?: FilesAiGenerationFacts;
  /** AI Gateway retries before the call fails as busy. */
  readonly capacityRetries?: number;
  /** The AI Gateway's `functionId` for the call. */
  readonly functionId: string;
  /**
   * Extra model input sent with the messages: `max_tokens`,
   * `response_format`, `chat_template_kwargs`, `frequency_penalty`.
   */
  readonly input?: Readonly<Record<string, unknown>>;
  /** Whose call it is; read from `runWithAiUsage` when left out. */
  readonly usage?: AiUsageContext;
}

/** The current call's options; set with `withWorkersAiCall`. */
export const WorkersAiCall = Context.Reference<WorkersAiCallOptions>(
  "teak/ai/WorkersAiCall",
  { defaultValue: () => ({ functionId: "teak.ai" }) }
);

/** Runs `effect`'s model calls with `options`. */
export const withWorkersAiCall =
  (options: WorkersAiCallOptions) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, WorkersAiCall, options);

const failures = new WeakMap<object, WorkersAiError>();

/** The `WorkersAi` failure an `AiError` came from, when it came from one. */
export const workersAiFailureOf = (
  error: AiError.AiError
): WorkersAiError | undefined => failures.get(error.reason);

const toAiError =
  (module: string, method: string) =>
  (failure: WorkersAiError): AiError.AiError => {
    const description =
      failure._tag === "WorkersAiMissing"
        ? "workers_ai_not_configured"
        : errorMessage(failure.cause);
    const reason = reasonOf(failure, description);
    failures.set(reason, failure);
    return AiError.make({ module, method, reason });
  };

const reasonOf = (
  failure: WorkersAiError,
  description: string
): AiError.AiErrorReason => {
  switch (failure._tag) {
    case "WorkersAiBusy":
      return new AiError.RateLimitError({});
    case "WorkersAiBroken":
      return new AiError.InternalProviderError({ description });
    default:
      return new AiError.InvalidRequestError({ description });
  }
};

/** Workers AI's chat format: a data URL for each image. */
const imageUrl = (part: Prompt.FilePart): string => {
  if (part.data instanceof URL) {
    return part.data.href;
  }
  if (typeof part.data === "string") {
    return part.data.startsWith("data:")
      ? part.data
      : `data:${part.mediaType};base64,${part.data}`;
  }
  let binary = "";
  for (const byte of part.data) {
    binary += String.fromCharCode(byte);
  }
  return `data:${part.mediaType};base64,${btoa(binary)}`;
};

type ChatPart =
  | { text: string; type: "text" }
  | { image_url: { url: string }; type: "image_url" };

interface ChatMessage {
  content: string | ChatPart[];
  role: string;
}

/**
 * A prompt as Workers AI chat messages. A message of text alone is sent as
 * one string, which is what Gemma's chat template has always been given.
 */
const chatMessages = (prompt: Prompt.Prompt): ChatMessage[] => {
  const messages: ChatMessage[] = [];
  for (const message of prompt.content) {
    if (message.role === "system") {
      messages.push({ content: message.content, role: "system" });
      continue;
    }
    if (message.role === "tool") {
      continue;
    }
    const parts: ChatPart[] = [];
    for (const part of message.content as ReadonlyArray<
      Prompt.TextPart | Prompt.FilePart | { readonly type: string }
    >) {
      if (part.type === "text") {
        parts.push({ text: (part as Prompt.TextPart).text, type: "text" });
      } else if (
        part.type === "file" &&
        (part as Prompt.FilePart).mediaType.startsWith("image/")
      ) {
        parts.push({
          image_url: { url: imageUrl(part as Prompt.FilePart) },
          type: "image_url",
        });
      }
    }
    const texts = parts.flatMap((part) =>
      part.type === "text" ? [part.text] : []
    );
    messages.push({
      content: texts.length === parts.length ? texts.join("") : parts,
      role: message.role,
    });
  }
  return messages;
};

const tokenCount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;

const finishReason = (value: unknown): Response.FinishPartEncoded["reason"] => {
  switch (value) {
    case "stop":
    case "length":
    case "content-filter":
      return value;
    case "content_filter":
      return "content-filter";
    default:
      return value === undefined ? "stop" : "other";
  }
};

/**
 * Workers AI's answer as response parts: the message text (an OpenAI-style
 * `choices` answer, a bare `response`, or a string), and the finish with the
 * token counts. No text part when the answer carries no text.
 */
export const answerParts = (answer: unknown): Response.PartEncoded[] => {
  const value = (
    typeof answer === "object" && answer !== null ? answer : {}
  ) as {
    choices?: Array<{
      finish_reason?: unknown;
      message?: { content?: unknown };
    }>;
    response?: unknown;
    usage?: { completion_tokens?: unknown; prompt_tokens?: unknown };
  };
  const choice = Array.isArray(value.choices) ? value.choices[0] : undefined;
  const text =
    typeof answer === "string"
      ? answer
      : (choice?.message?.content ?? value.response);
  const inputTokens = tokenCount(value.usage?.prompt_tokens);
  const outputTokens = tokenCount(value.usage?.completion_tokens);
  return [
    ...(typeof text === "string" ? [{ type: "text" as const, text }] : []),
    {
      type: "finish",
      reason: finishReason(choice?.finish_reason),
      usage: {
        inputTokens: { total: inputTokens },
        outputTokens: { total: outputTokens },
      },
    },
  ];
};

const NO_STREAMING = new AiError.InvalidRequestError({
  description: "Teak doesn't stream Workers AI answers",
});

/** A Workers AI chat model (Gemma) as Effect's `LanguageModel`. */
export const WorkersAiLanguageModel = {
  make: (model: string) =>
    Effect.gen(function* () {
      const ai = yield* WorkersAi;
      return yield* LanguageModel.make({
        generateText: (options) =>
          Effect.gen(function* () {
            const call = yield* WorkersAiCall;
            const answer = yield* ai
              .run({
                ...(call.aiFacts ? { aiFacts: call.aiFacts } : {}),
                ...(call.capacityRetries === undefined
                  ? {}
                  : { capacityRetries: call.capacityRetries }),
                functionId: call.functionId,
                ...(call.usage ? { usage: call.usage } : {}),
                input: {
                  ...call.input,
                  messages: chatMessages(options.prompt),
                },
                model,
              })
              .pipe(
                Effect.mapError(
                  toAiError("WorkersAiLanguageModel", "generateText")
                )
              );
            return answerParts(answer);
          }),
        streamText: () =>
          Stream.fail(
            AiError.make({
              module: "WorkersAiLanguageModel",
              method: "streamText",
              reason: NO_STREAMING,
            })
          ),
      });
    }),

  layer: (model: string) =>
    Layer.effect(
      LanguageModel.LanguageModel,
      WorkersAiLanguageModel.make(model)
    ),

  /** The model as an `effect/ai` `Model`, named for spans and plans. */
  model: (model: string) =>
    Model.make("workers-ai", model, WorkersAiLanguageModel.layer(model)),
};

/** A Workers AI embedding model (EmbeddingGemma) as `EmbeddingModel`. */
export const WorkersAiEmbeddingModel = {
  make: (model: string) =>
    Effect.gen(function* () {
      const ai = yield* WorkersAi;
      return yield* EmbeddingModel.make({
        embedMany: ({ inputs }) =>
          Effect.gen(function* () {
            const call = yield* WorkersAiCall;
            const answer = yield* ai
              .run({
                ...(call.capacityRetries === undefined
                  ? {}
                  : { capacityRetries: call.capacityRetries }),
                functionId: call.functionId,
                ...(call.usage ? { usage: call.usage } : {}),
                input: { input: [...inputs] },
                model,
              })
              .pipe(
                Effect.mapError(
                  toAiError("WorkersAiEmbeddingModel", "embedMany")
                )
              );
            const data = (answer as { data?: unknown } | null)?.data;
            const results = Array.isArray(data)
              ? data.map(
                  (item) => (item as { embedding?: unknown } | null)?.embedding
                )
              : [];
            if (
              !results.every(
                (vector): vector is number[] =>
                  Array.isArray(vector) &&
                  vector.every((value) => typeof value === "number")
              )
            ) {
              return yield* AiError.make({
                module: "WorkersAiEmbeddingModel",
                method: "embedMany",
                reason: new AiError.InvalidOutputError({
                  description: "embedding_output_invalid",
                }),
              });
            }
            const usage = (answer as { usage?: { prompt_tokens?: unknown } })
              .usage;
            return {
              results,
              usage: { inputTokens: tokenCount(usage?.prompt_tokens) },
            };
          }),
      });
    }),

  layer: (model: string) =>
    Layer.effect(
      EmbeddingModel.EmbeddingModel,
      WorkersAiEmbeddingModel.make(model)
    ),

  model: (model: string) =>
    Model.make("workers-ai", model, WorkersAiEmbeddingModel.layer(model)),
};

/** A chat answer with no tools. */
export type TextResponse = LanguageModel.GenerateTextResponse<
  Record<string, never>
>;

/** One chat call on Workers AI `model` through `LanguageModel`. */
export const generateText = (
  model: string,
  call: WorkersAiCallOptions,
  prompt: Prompt.RawInput
): Effect.Effect<TextResponse, AiError.AiError, WorkersAi> =>
  LanguageModel.generateText({ prompt }).pipe(
    withWorkersAiCall(call),
    Effect.provide(WorkersAiLanguageModel.layer(model))
  );

/** Embeddings for `texts` from Workers AI `model` through `EmbeddingModel`. */
export const embedMany = (
  model: string,
  call: WorkersAiCallOptions,
  texts: readonly string[]
): Effect.Effect<
  EmbeddingModel.EmbedManyResponse,
  AiError.AiError,
  WorkersAi
> =>
  EmbeddingModel.EmbeddingModel.use((embeddings) =>
    embeddings.embedMany(texts)
  ).pipe(
    withWorkersAiCall(call),
    Effect.provide(WorkersAiEmbeddingModel.layer(model))
  );

/** Whether the answer carried any text at all (`""` counts). */
export const hasText = (response: TextResponse) =>
  response.content.some((part) => part.type === "text");

const decodeDecisions = Schema.decodeUnknownEffect(
  CloudflareSchema.DecisionsResponse
);

/**
 * `@effect/ai-cloudflare`'s Clef client over the Worker's `AI` binding, not
 * the REST API: `createDecisions` runs `@cf/cloudflare/<model>` through
 * `WorkersAi` (the AI Gateway) and decodes the answer with the package's own
 * schema. Its `client` is never called; nothing here goes over HTTP.
 */
export const WorkersAiCloudflareClient = {
  layer: Layer.effect(
    CloudflareClient,
    Effect.gen(function* () {
      const ai = yield* WorkersAi;
      const toError = toAiError("CloudflareClient", "createDecisions");
      return CloudflareClient.of({
        client: HttpClient.make(() =>
          Effect.die(new Error("Clef runs on the AI binding, not over HTTP"))
        ),
        createDecisions: (payload) =>
          Effect.gen(function* () {
            const call = yield* WorkersAiCall;
            const answer = yield* ai
              .run({
                ...(call.capacityRetries === undefined
                  ? {}
                  : { capacityRetries: call.capacityRetries }),
                functionId: call.functionId,
                ...(call.usage ? { usage: call.usage } : {}),
                input: { ...payload },
                model: `@cf/cloudflare/${payload.model}`,
              })
              .pipe(Effect.mapError(toError));
            return yield* decodeDecisions(answer).pipe(
              Effect.mapError((error) =>
                AiError.make({
                  module: "CloudflareClient",
                  method: "createDecisions",
                  reason: AiError.InvalidResponseError.fromSchemaError(error),
                })
              )
            );
          }),
      });
    })
  ),
};
