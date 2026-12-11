import { isVisualStyle, type VisualStyle } from "@teak/shared/constants";
import { readVisualStylesDecision } from "@teak/shared/files/decisions";
import { HIDDEN_TAG_KEYS } from "@teak/shared/tags";
import { Effect } from "effect";
import { errorMessage } from "../../errors";
import {
  buildLinkMetadataPrompt,
  buildTextMetadataPrompt,
  filesOpErrorCode,
  normalizeAiLanguage,
  normalizeImageOcrText,
  readFilesAiGenerationFacts,
  TEXT_METADATA_MODEL_ID,
  validateTextMetadata,
} from "../../protocol";
import { causeOf, StepFailed } from "../step";
import { observeAiGeneration, type WorkflowTelemetry } from "../telemetry";
import { type CardJob, cardWrites } from "./context";
import type { UpdateCardAiArgs } from "./vault/rpc";

const RASTER_THUMBNAIL_PENDING_ERROR = /waiting for a raster thumbnail/iu;
export const METADATA_UNAVAILABLE = "files_worker_metadata_unavailable";
const INVALID_DIAGNOSTICS = "failed to validate JSON metadata diagnostics";
const INVALID_RESPONSE = "failed to validate JSON metadata response";

/** The AI provider was busy; the op said so with `AI_CAPACITY`. */
export const isAiProviderCapacityError = (error: unknown): boolean =>
  filesOpErrorCode(causeOf(error)) === "AI_CAPACITY";

/** AI that may still come: it was busy, answered badly or isn't ready. */
export const isAiMetadataDeferredError = (failure: unknown): boolean => {
  const error = causeOf(failure);
  const code = filesOpErrorCode(error);
  if (code) {
    return code === "AI_CAPACITY" || code === "AI_INVALID_OUTPUT";
  }
  const message = errorMessage(error);
  return (
    message.endsWith(INVALID_DIAGNOSTICS) ||
    message.endsWith(INVALID_RESPONSE) ||
    RASTER_THUMBNAIL_PENDING_ERROR.test(message) ||
    message.endsWith(METADATA_UNAVAILABLE)
  );
};

export const normalizeAiTags = (tags: readonly string[]): string[] =>
  Array.from(
    new Set(
      tags
        .filter((tag): tag is string => typeof tag === "string")
        .map((tag) => tag.trim().toLowerCase())
        .filter(
          (tag) => tag && !(HIDDEN_TAG_KEYS as readonly string[]).includes(tag)
        )
    )
  );

export interface GeneratedMetadata {
  aiLanguage?: string;
  aiSummary: string;
  aiTags: string[];
}

const languageOf = (value: unknown): Pick<GeneratedMetadata, "aiLanguage"> => {
  const aiLanguage = normalizeAiLanguage(value);
  return aiLanguage ? { aiLanguage } : {};
};

type CardAiWrite = UpdateCardAiArgs;

/** Saves AI output to the card under the run's revision. */
export const saveCardAi = (job: CardJob, args: CardAiWrite) =>
  cardWrites(job).updateCardAI(args);

const generateWorkerMetadata = Effect.fn("cardProcessing.generateMetadata")(
  function* (
    job: CardJob,
    telemetry: WorkflowTelemetry,
    op: "generate-text-metadata" | "generate-link-metadata",
    prompt: string
  ) {
    const isLink = op === "generate-link-metadata";
    const result = yield* observeAiGeneration(
      telemetry,
      {
        functionId: isLink ? "teak.ai.metadata.link" : "teak.ai.metadata.text",
        model: TEXT_METADATA_MODEL_ID,
        traceId: job.cardId,
      },
      Effect.gen(function* () {
        const outcome = yield* job.deps.filesOp({ op, params: { prompt } });
        if (outcome.kind === "declined") {
          return yield* new StepFailed({ message: METADATA_UNAVAILABLE });
        }
        const facts = readFilesAiGenerationFacts(outcome.data);
        if (!facts) {
          return yield* new StepFailed({ message: INVALID_DIAGNOSTICS });
        }
        const metadata = validateTextMetadata(outcome.data);
        if (!metadata) {
          return yield* new StepFailed({ message: INVALID_RESPONSE });
        }
        return { output: metadata, usage: facts.usage };
      })
    );
    return {
      aiSummary: result.output.summary,
      aiTags: normalizeAiTags(result.output.tags),
      ...languageOf(result.output.language),
    } satisfies GeneratedMetadata as GeneratedMetadata;
  }
);

export const generateTextMetadata = (
  job: CardJob,
  telemetry: WorkflowTelemetry,
  content: string,
  title?: string
) =>
  generateWorkerMetadata(
    job,
    telemetry,
    "generate-text-metadata",
    buildTextMetadataPrompt(content, title)
  );

export const generateLinkMetadata = (
  job: CardJob,
  telemetry: WorkflowTelemetry,
  content: string,
  url?: string
) =>
  generateWorkerMetadata(
    job,
    telemetry,
    "generate-link-metadata",
    buildLinkMetadataPrompt(content, url)
  );

export interface ImageMetadata extends GeneratedMetadata {
  aiOcrText?: string;
  ocrChecked: boolean;
  visualStyles?: VisualStyle[];
}

export const generateImageMetadataForStoredKey = Effect.fn(
  "cardProcessing.generateImageMetadata"
)(function* (
  job: CardJob,
  sourceKey: string,
  title?: string,
  options: { telemetry?: WorkflowTelemetry } = {}
) {
  const outcome = yield* job.deps.filesOp({
    op: "generate-image-metadata",
    params: {
      sourceKey,
      ...(title ? { title } : {}),
      ...(options.telemetry ? { visualStyles: true } : {}),
    },
  });
  if (outcome.kind === "declined") {
    return yield* new StepFailed({
      message:
        "Image analysis is waiting for a raster thumbnail (worker unavailable)",
    });
  }
  const visualStyles = options.telemetry
    ? yield* readClefVisualStyles(
        job,
        options.telemetry,
        outcome.data.visualStyles
      )
    : undefined;
  // The op already tidies the text. It sends none when its answer ran past
  // the output cap, so the image counts as read only when `text` came back.
  const text =
    typeof outcome.data.text === "string" ? outcome.data.text : undefined;
  const aiOcrText =
    text === undefined ? undefined : normalizeImageOcrText(text);
  const metadata: ImageMetadata = {
    aiSummary: outcome.data.summary,
    aiTags: normalizeAiTags(outcome.data.tags),
    ...languageOf(outcome.data.language),
    ...(aiOcrText ? { aiOcrText } : {}),
    ocrChecked: text !== undefined,
    ...(visualStyles ? { visualStyles } : {}),
  };
  return metadata;
});

const readClefVisualStyles = (
  job: CardJob,
  telemetry: WorkflowTelemetry,
  value: unknown
): Effect.Effect<VisualStyle[] | undefined> => {
  if (value === undefined) {
    return Effect.succeed(undefined);
  }
  const decision = readVisualStylesDecision(value, isVisualStyle);
  if (!decision) {
    return Effect.succeed(undefined);
  }
  return observeAiGeneration(
    telemetry,
    {
      functionId: "teak.ai.decision.decide-visual-styles",
      model: decision.model,
      traceId: job.cardId,
    },
    Effect.succeed({ usage: decision.usage })
  ).pipe(Effect.as(decision.styles as VisualStyle[]));
};

// Whisper invents these closing lines for silence, tones and beeps. A
// transcript made only of them on short audio is not speech.
const WHISPER_HALLUCINATION_PHRASES = new Set([
  "thank you",
  "thank you very much",
  "thanks",
  "thanks for watching",
  "thank you for watching",
  "thanks for listening",
  "thank you for listening",
  "please subscribe",
  "like and subscribe",
  "subtitles by the amaraorg community",
  "bye",
  "you",
]);
const SHORT_AUDIO_MAX_SECONDS = 30;
const NON_WORD_CHARACTERS = /[^\p{L}\p{N}\s]/gu;
const WHITESPACE_RUN = /\s+/gu;
// A full stop inside a word ("Amara.org") doesn't end a sentence.
const SENTENCE_BREAK = /[!?\n]+|\.+(?=\s|$)/u;

const normalizeTranscriptPhrase = (value: string) =>
  value
    .toLowerCase()
    .replace(NON_WORD_CHARACTERS, "")
    .replace(WHITESPACE_RUN, " ")
    .trim();

export const sanitizeTranscript = (
  text: string | null | undefined,
  options: { durationSeconds?: number } = {}
): string | null => {
  const trimmed = text?.trim() ?? "";
  if (!normalizeTranscriptPhrase(trimmed)) {
    return null;
  }
  const { durationSeconds } = options;
  const isShortAudio =
    typeof durationSeconds !== "number" ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= SHORT_AUDIO_MAX_SECONDS;
  if (isShortAudio) {
    const phrases = trimmed
      .split(SENTENCE_BREAK)
      .map(normalizeTranscriptPhrase)
      .filter(Boolean);
    if (phrases.every((phrase) => WHISPER_HALLUCINATION_PHRASES.has(phrase))) {
      return null;
    }
  }
  return text ?? null;
};
