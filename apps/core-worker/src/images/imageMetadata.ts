import { Effect, Result } from "effect";
import { AiCallFailed, aiFailure, runAi } from "../ai/aiEffect";
import { generateText, hasText } from "../ai/models";
import type { WorkersAi } from "../ai/workersAi";
import { errorMessage } from "../errors";
import type { CoreEnv as Env } from "../index";
import { InvalidOpInput, OpFailure, runOpEffect } from "../opFailure";
import {
  type FilesImageMetadataResult,
  IMAGE_LANGUAGE_RULES,
  MAX_IMAGE_OCR_CHARS,
  normalizeImageOcrText,
  validateTextMetadata,
} from "../protocol";
import {
  discardImageResponse,
  ImageFetchFailed,
  transformedImage,
} from "./imageFacts";
import { buildImageTransformOptions, IMAGE_RENDITIONS } from "./imageTransform";

export const IMAGE_METADATA_MODEL_ID = "@cf/google/gemma-4-26b-a4b-it";
export const MAX_IMAGE_METADATA_OUTPUT_TOKENS = 2048;
export const MAX_IMAGE_METADATA_VALIDATION_RETRIES = 2;
const MAX_PROMPT_CHARS = 6000;
export const INVALID_IMAGE_OUTPUT = "invalid_image_metadata_output";

export const IMAGE_ANALYSIS_SYSTEM_PROMPT = `You are an expert image analyzer. Generate relevant tags and a concise summary for the given image, and read any text in it. Answer directly without thinking step by step.

Guidelines:
- Tags should be 5-6 single words describing objects, scenes, concepts, emotions (no spaces, no hyphens)
- Summary should be 1-2 sentences describing what the image shows
- Focus on the main visual elements and context
- Use clear, searchable language
- Text is every legible word, number and symbol in the image, copied exactly as written, in reading order, with its line breaks, up to ${MAX_IMAGE_OCR_CHARS} characters. Keep the original language and script; do not translate or correct it.
- Never describe the image in text. If the image has no legible text, text is "".
${IMAGE_LANGUAGE_RULES}

Respond with a single JSON object using exactly this shape and no other keys:
{"tags": ["word", "word"], "summary": "...", "text": "...", "language": "xx"}`;

export type ImageMetadataResult = FilesImageMetadataResult;

const boundPrompt = (content: string): string => {
  if (content.length <= MAX_PROMPT_CHARS) {
    return content;
  }
  return `${content.slice(0, MAX_PROMPT_CHARS)}\n\n[Content truncated]`;
};

const RETRY_IMAGE_OCR_CHARS = 1000;

export const validationRetryPrompt = (
  prompt: string,
  attempt: number
): string => {
  if (attempt === 0) {
    return prompt;
  }
  const text =
    attempt >= MAX_IMAGE_METADATA_VALIDATION_RETRIES
      ? 'text set to ""'
      : `text cut to at most ${RETRY_IMAGE_OCR_CHARS} characters`;
  return `JSON validation retry ${attempt}: your last answer was not valid JSON, possibly cut off. Return only the required JSON object with tags, summary, language and ${text}. Do not include markdown, commentary, or any other keys.\n\n${prompt}`;
};

const stripJsonFences = (text: string): string => {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/u.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
};

const parseJson = (raw: string): unknown =>
  Result.try(() => JSON.parse(raw)).pipe(Result.getOrElse(() => null));

export const parseImageMetadata = (raw: string): ImageMetadataResult | null => {
  const value = parseJson(stripJsonFences(raw));
  const metadata = validateTextMetadata(value);
  const summary = metadata?.summary.trim();
  if (!(metadata?.tags.length && summary)) {
    return null;
  }
  // `text` is optional, so an older prompt's answer still parses; any other
  // type fails validation and is retried.
  const rawText = (value as { text?: unknown }).text;
  if (rawText !== undefined && typeof rawText !== "string") {
    return null;
  }
  // A read that found nothing is `""`, so callers can tell it from an
  // answer without `text` (an older Worker).
  const text =
    rawText === undefined ? undefined : (normalizeImageOcrText(rawText) ?? "");
  return {
    summary,
    tags: metadata.tags,
    ...(metadata.language ? { language: metadata.language } : {}),
    ...(text === undefined ? {} : { text }),
  };
};

/** The media type a data URL names; images the AI reads are JPEG or PNG. */
const imageMediaType = (dataUrl: string): string =>
  /^data:([^;,]+)/u.exec(dataUrl)?.[1] ?? "image/jpeg";

export const toDataUrl = (bytes: Uint8Array, mediaType: string): string =>
  `data:${mediaType};base64,${bytes.toBase64()}`;

export const imageForAi = (
  env: Env,
  origin: string,
  sourceKey: string,
  now = Math.floor(Date.now() / 1000),
  imageFetch: typeof fetch = fetch as typeof fetch
) =>
  Effect.gen(function* () {
    const renditionResponse = yield* transformedImage(
      env,
      origin,
      sourceKey,
      {
        ...buildImageTransformOptions("detail"),
        anim: false,
        format: "jpeg",
        height: IMAGE_RENDITIONS.detail.edge,
      },
      imageFetch,
      now
    );

    const contentType =
      renditionResponse.headers.get("content-type")?.split(";")[0]?.trim() ??
      "image/jpeg";
    if (!(renditionResponse.ok && contentType.startsWith("image/"))) {
      yield* discardImageResponse(renditionResponse);
      return yield* new OpFailure("image_transform_failed");
    }
    const bytes = new Uint8Array(
      yield* Effect.tryPromise({
        try: () => renditionResponse.arrayBuffer(),
        catch: (cause) => new ImageFetchFailed({ cause }),
      })
    );
    if (bytes.byteLength === 0) {
      return yield* new OpFailure("image_transform_failed");
    }
    return { bytes, contentType, dataUrl: toDataUrl(bytes, contentType) };
  });
export const loadImageForAi = (...args: Parameters<typeof imageForAi>) =>
  runOpEffect(imageForAi(...args));

interface VisionJsonRequest<T> {
  frequencyPenalty?: number;
  functionId: string;
  imageDataUrl: string;
  parse: (raw: string) => T | null;
  prompt: (validationAttempt: number) => string;
  system: string;
}

const MALFORMED_RESPONSE = "malformed_workers_ai_response";

/** What an image AI call fails with. */
export type ImageAiError = OpFailure | AiCallFailed;

/** The message the failure is thrown with, which decides a retry. */
const thrownMessage = (error: ImageAiError): string =>
  errorMessage(error instanceof AiCallFailed ? error.cause : error);

/**
 * One vision call for JSON, tried again (up to
 * `MAX_IMAGE_METADATA_VALIDATION_RETRIES` more times) when its answer is
 * malformed or fails `parse`. Out of tries, a malformed answer fails with
 * `AiCallFailed` (INTERNAL) and an unparseable one with INVALID_INPUT.
 */
const visionJson = <T>(
  request: VisionJsonRequest<T>
): Effect.Effect<
  { validationAttempt: number; value: T },
  ImageAiError,
  WorkersAi
> => {
  const attempt = (validationAttempt: number) =>
    Effect.gen(function* () {
      const response = yield* generateText(
        IMAGE_METADATA_MODEL_ID,
        {
          functionId: request.functionId,
          input: {
            max_tokens: MAX_IMAGE_METADATA_OUTPUT_TOKENS,
            response_format: { type: "json_object" },
            // Gemma 4 thinks by default, and its reasoning shares
            // max_tokens: on dense images it spent the whole cap and
            // answered with empty or cut-off content.
            chat_template_kwargs: { enable_thinking: false },
            ...(request.frequencyPenalty === undefined
              ? {}
              : { frequency_penalty: request.frequencyPenalty }),
          },
        },
        [
          { content: request.system, role: "system" },
          {
            content: [
              { text: request.prompt(validationAttempt), type: "text" },
              {
                data: request.imageDataUrl,
                mediaType: imageMediaType(request.imageDataUrl),
                type: "file",
              },
            ],
            role: "user",
          },
        ]
      ).pipe(Effect.mapError((error) => aiFailure(error)));
      if (!hasText(response)) {
        return yield* new AiCallFailed({
          cause: new Error(MALFORMED_RESPONSE),
        });
      }
      const text = response.text;
      const value = request.parse(text);
      if (value === null) {
        return yield* new InvalidOpInput(INVALID_IMAGE_OUTPUT);
      }
      return { validationAttempt, value };
    });
  const from = (
    validationAttempt: number
  ): Effect.Effect<
    { validationAttempt: number; value: T },
    ImageAiError,
    WorkersAi
  > =>
    attempt(validationAttempt).pipe(
      Effect.catchIf(
        (error) =>
          validationAttempt < MAX_IMAGE_METADATA_VALIDATION_RETRIES &&
          [INVALID_IMAGE_OUTPUT, MALFORMED_RESPONSE].includes(
            thrownMessage(error)
          ),
        () => from(validationAttempt + 1)
      )
    );
  return from(0);
};

/** Tags, summary, language and text for an image, as an Effect. */
export const imageMetadata = (
  imageDataUrl: string,
  title?: string | null
): Effect.Effect<ImageMetadataResult, ImageAiError, WorkersAi> =>
  Effect.gen(function* () {
    const basePrompt = boundPrompt(
      title
        ? `Image title: ${title}\n\nAnalyze this image, generate tags and summary, and read its text:`
        : "Analyze this image, generate tags and summary, and read its text:"
    );
    const { validationAttempt, value } = yield* visionJson({
      // Some images send it repeating one line of `text` until the cap cuts
      // the JSON off. A light penalty stops that and still keeps text that
      // really repeats; 0.6 started dropping it.
      frequencyPenalty: 0.3,
      functionId: "teak.ai.metadata.image",
      imageDataUrl,
      parse: parseImageMetadata,
      prompt: (attempt) => validationRetryPrompt(basePrompt, attempt),
      system: IMAGE_ANALYSIS_SYSTEM_PROMPT,
    });
    if (validationAttempt >= MAX_IMAGE_METADATA_VALIDATION_RETRIES) {
      // The last attempt asked for no text, so its answer can't say the
      // image has none. Without `text`, callers leave the image unread.
      const { text: _skipped, ...withoutText } = value;
      return withoutText;
    }
    return value;
  });

export const generateImageMetadata = (
  env: Env,
  {
    image,
    origin,
    sourceKey,
    title,
  }: {
    image?: { dataUrl: string };
    origin: string;
    sourceKey: string;
    title?: string | null;
  },
  now = Math.floor(Date.now() / 1000),
  imageFetch: typeof fetch = fetch as typeof fetch
) =>
  Effect.gen(function* () {
    const { dataUrl: imageDataUrl } =
      image ?? (yield* imageForAi(env, origin, sourceKey, now, imageFetch));
    return yield* imageMetadata(imageDataUrl, title);
  });
export const generateImageMetadataForOp = (
  ...args: Parameters<typeof generateImageMetadata>
) => runAi(args[0], generateImageMetadata(...args));

export const IMAGE_TEXT_SYSTEM_PROMPT = `You read the text in images. Answer directly without thinking step by step.

- Copy every legible word, number and symbol exactly as written, in reading order, with its line breaks, up to ${MAX_IMAGE_OCR_CHARS} characters.
- Keep the original language and script; do not translate or correct it.
- Never describe the image. If it has no legible text, text is "".

Respond with a single JSON object using exactly this shape and no other keys:
{"text": "..."}`;

const IMAGE_TEXT_PROMPT = "Read the text in this image:";

const imageTextRetryPrompt = (attempt: number): string =>
  attempt === 0
    ? IMAGE_TEXT_PROMPT
    : `JSON validation retry ${attempt}: your last answer was not valid JSON, possibly cut off. Return only the JSON object with text cut to at most ${RETRY_IMAGE_OCR_CHARS} characters. Do not include markdown, commentary, or any other keys.\n\n${IMAGE_TEXT_PROMPT}`;

export const parseImageText = (raw: string): { text: string } | null => {
  const value = parseJson(stripJsonFences(raw));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const { text } = value as { text?: unknown };
  return typeof text === "string"
    ? { text: normalizeImageOcrText(text) ?? "" }
    : null;
};

/** The text in an image, as an Effect. */
export const imageText = (
  imageDataUrl: string,
  functionId: string
): Effect.Effect<string, ImageAiError, WorkersAi> =>
  visionJson({
    functionId,
    imageDataUrl,
    parse: parseImageText,
    prompt: imageTextRetryPrompt,
    system: IMAGE_TEXT_SYSTEM_PROMPT,
  }).pipe(Effect.map(({ value }) => value.text));

export const readImageText = (
  env: Env,
  imageDataUrl: string,
  functionId: string
): Promise<string> => runAi(env, imageText(imageDataUrl, functionId));

export const extractImageText = (
  env: Env,
  { origin, sourceKey }: { origin: string; sourceKey: string },
  now = Math.floor(Date.now() / 1000),
  imageFetch: typeof fetch = fetch as typeof fetch
) =>
  Effect.gen(function* () {
    const { dataUrl } = yield* imageForAi(
      env,
      origin,
      sourceKey,
      now,
      imageFetch
    );
    return { text: yield* imageText(dataUrl, "teak.ai.ocr.image") };
  });
export const extractImageTextForOp = (
  ...args: Parameters<typeof extractImageText>
) => runAi(args[0], extractImageText(...args));
