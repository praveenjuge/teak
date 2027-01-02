import { cardLinkTokensToText } from "@teak/shared/cards/cardLinks";
import {
  extractVisualStylesFromTags,
  isVisualStyleCardType,
} from "@teak/shared/constants";
import { inferFileFormat } from "@teak/shared/files/fileFormats";
import {
  stageCompleted,
  stagePending,
} from "@teak/shared/cards/processingStatus";
import { Clock, Effect, Result } from "effect";
import { withAiUsage } from "../../ai/aiUsage";
import { errorMessage } from "../../errors";
import {
  AI_METADATA_PROMPT_VERSION,
  buildLinkMetadataPrompt,
  isScannedPdf,
  MAX_AI_METADATA_INPUT_CHARS,
} from "../../protocol";
import { call, isNonRetryable } from "../step";
import type { WorkflowTelemetry } from "../telemetry";
import {
  generateImageMetadataForStoredKey,
  generateLinkMetadata,
  generateTextMetadata,
  isAiMetadataDeferredError,
  isAiProviderCapacityError,
  saveCardAi,
} from "./aiMetadata";
import { hasCaptionSource, lookupVideoCaptions } from "./captions/index";
import {
  type CardDoc,
  type CardJob,
  cardWrites,
  type HeldWrite,
  type LoadedCard,
  loadAndMark,
  loadCard,
} from "./context";
import {
  extractFileTextForKey,
  processAudioCard,
  readScannedPdfText,
  storeDocumentText,
} from "./files";
import { resolveImageAnalysisKey } from "./imageAnalysisKey";
import { hydrateArchivedMetadata } from "./rawMetadata";

interface LinkPreviewFields {
  author?: string;
  description?: string;
  publishedAt?: string;
  publisher?: string;
  status?: string;
  title?: string;
}

export const buildLinkContentParts = (
  card: {
    content?: string;
    metadata?: { linkPreview?: LinkPreviewFields };
    url?: string;
  },
  siteSummary?: string,
  bodyText?: string | { kind: "article"; text: string }
): string[] => {
  const preview =
    card.metadata?.linkPreview?.status === "success"
      ? card.metadata.linkPreview
      : undefined;
  const contentParts: string[] = [];
  if (preview?.title) {
    contentParts.push(`Title: ${preview.title}`);
  }
  if (preview?.description) {
    contentParts.push(`Description: ${preview.description}`);
  }
  if (preview?.author) {
    contentParts.push(`Author: ${preview.author}`);
  }
  if (preview?.publisher) {
    contentParts.push(`Publisher: ${preview.publisher}`);
  }
  if (preview?.publishedAt) {
    contentParts.push(`Published: ${preview.publishedAt}`);
  }
  const fromPage = contentParts.length > 0;
  if (!fromPage) {
    const urlFallback = card.url || card.content;
    if (urlFallback) {
      contentParts.push(`URL: ${urlFallback}`);
    }
  }
  const partsBeforeText = contentParts.length;
  const promptOverhead = buildLinkMetadataPrompt(
    "",
    card.url || card.content
  ).length;
  const body =
    typeof bodyText === "string"
      ? ([TRANSCRIPT_LABEL, bodyText] as const)
      : ([ARTICLE_LABEL, bodyText?.text] as const);
  for (const [label, text] of [[SUMMARY_LABEL, siteSummary], body] as const) {
    const trimmed = text?.trim();
    if (!trimmed) {
      continue;
    }
    const used = contentParts.reduce(
      (total, part) => total + part.length + 1,
      0
    );
    const room =
      MAX_AI_METADATA_INPUT_CHARS - promptOverhead - used - label.length;
    if (room > 0) {
      contentParts.push(`${label}${trimmed.slice(0, room)}`);
    }
  }
  if (
    card.metadata?.linkPreview &&
    !fromPage &&
    contentParts.length === partsBeforeText
  ) {
    return [];
  }
  return contentParts;
};

const SUMMARY_LABEL = "Summary: ";
const TRANSCRIPT_LABEL = "Transcript: ";
const ARTICLE_LABEL = "Article: ";

const linkSiteSummary = (job: CardJob, loaded: LoadedCard) => {
  const { card } = loaded;
  const linkCategory = card.metadata?.linkCategory;
  if (!linkCategory) {
    return Effect.succeed(undefined);
  }
  return hydrateArchivedMetadata(
    job.env,
    { keyPrefix: loaded.keyPrefix, userId: job.origin.vault },
    { id: card.id, metadata: { linkCategory } }
  ).pipe(
    Effect.map((hydrated): string | undefined => {
      const raw = hydrated.metadata.linkCategory?.raw as
        { remote?: { sourceUrl?: unknown; summary?: unknown } } | undefined;
      if (raw?.remote?.sourceUrl !== (card.url || linkCategory.sourceUrl)) {
        return undefined;
      }
      const summary = raw?.remote?.summary;
      return typeof summary === "string" ? summary : undefined;
    }),
    Effect.catch((error) =>
      Effect.logWarning("[cardProcessing/metadata] site summary unavailable", {
        cardId: job.cardId,
        message: errorMessage(error),
      }).pipe(Effect.as(undefined))
    )
  );
};

export interface MetadataResult {
  aiLanguage?: string;
  aiPromptVersion?: number;
  aiTagsCount: number;
  cardType?: string;
  confidence: number;
  hasSummary: boolean;
  hasTranscript: boolean;
  mode: "completed" | "deferred" | "skipped";
}

const nothing = (mode: MetadataResult["mode"]): MetadataResult => ({
  aiTagsCount: 0,
  confidence: 0,
  hasSummary: false,
  hasTranscript: false,
  mode,
});

export interface MetadataOptions {
  capacity: "defer" | "retry";
  held?: readonly HeldWrite[];
  lastAttempt?: boolean;
  markInProgress?: boolean;
  restorePendingOnDefer: boolean;
  /** The video is known to have no soundtrack: skip its transcript. */
  silentVideo?: boolean;
}

interface Generated {
  aiLanguage?: string;
  aiOcrText?: string;
  aiSummary: string;
  aiTags: string[];
  aiTranscript?: string;
  confidence: number;
  ocrChecked?: boolean;
  visualStyles?: string[];
}

const videoCaptions = Effect.fn(function* (job: CardJob, card: CardDoc) {
  if (!hasCaptionSource(card.url)) {
    return;
  }
  return (
    (yield* lookupVideoCaptions(card.url as string, {
      pinnedFetch: job.deps.pinnedFetch,
      resolveDns: job.deps.resolveDns,
    })) ?? undefined
  );
});

const transcribeVideo = (
  job: CardJob,
  telemetry: WorkflowTelemetry,
  loaded: LoadedCard
) =>
  loaded.card.fileKey
    ? processAudioCard(job, telemetry, loaded, { recordFacts: false }).pipe(
        Effect.map(({ transcript }) => transcript ?? undefined),
        Effect.catch((error) =>
          Effect.logWarning(
            "[cardProcessing/metadata] video transcript unavailable",
            { cardId: job.cardId, message: errorMessage(error) }
          ).pipe(Effect.as(undefined))
        )
      )
    : Effect.succeed(undefined);

const keepDocumentText = (
  job: CardJob,
  loaded: LoadedCard,
  extracted: { pageCount?: number; text: string }
) =>
  storeDocumentText(job, loaded, extracted).pipe(
    Effect.asVoid,
    Effect.catch((error) =>
      isNonRetryable(error)
        ? Effect.fail(error)
        : Effect.logWarning(
            "[cardProcessing/metadata] document text not stored",
            {
              cardId: job.cardId,
              message: errorMessage(error),
            }
          )
    )
  );

const paletteText = (card: CardDoc): string => {
  let content = card.content || "";
  if (card.colors && card.colors.length > 0) {
    const colorInfo = card.colors
      .map((color) => `${color.hex}${color.name ? ` (${color.name})` : ""}`)
      .join(", ");
    content = `Colors: ${colorInfo}\n${content}`;
  }
  return content;
};

const readScan = (job: CardJob, sourceKey: string, options: MetadataOptions) =>
  readScannedPdfText(job, sourceKey).pipe(
    Effect.map((text): string | null => text),
    Effect.catch((error) =>
      !options.lastAttempt || isAiProviderCapacityError(error)
        ? Effect.fail(error)
        : Effect.logWarning("[cardProcessing/metadata] scan not read", {
            cardId: job.cardId,
            message: errorMessage(error),
          }).pipe(Effect.as(null))
    )
  );

const generateForType = Effect.fn(function* (
  job: CardJob,
  telemetry: WorkflowTelemetry,
  loaded: LoadedCard,
  cardType: string,
  options: MetadataOptions
) {
  const { card } = loaded;
  const empty: Generated = { aiSummary: "", aiTags: [], confidence: 0.9 };
  switch (cardType) {
    case "text":
    case "quote": {
      // An emptied note has nothing to describe; the model would make it up.
      if (!card.content?.trim()) {
        return empty;
      }
      const result = yield* generateTextMetadata(
        job,
        telemetry,
        cardLinkTokensToText(card.content ?? "")
      );
      return { ...result, confidence: 0.95 } satisfies Generated;
    }
    case "image": {
      const imageKey = resolveImageAnalysisKey(card);
      if (!imageKey) {
        return empty;
      }
      const result = yield* generateImageMetadataForStoredKey(
        job,
        imageKey,
        undefined,
        { telemetry }
      );
      return {
        ...result,
        confidence: 0.9,
        ocrChecked: result.ocrChecked,
        visualStyles:
          result.visualStyles ?? extractVisualStylesFromTags(result.aiTags),
      } satisfies Generated;
    }
    case "video": {
      const transcribe = options.silentVideo
        ? Effect.succeed(undefined)
        : transcribeVideo(job, telemetry, loaded);
      if (!card.thumbnailKey) {
        const aiTranscript = yield* transcribe;
        if (!aiTranscript) {
          return empty;
        }
        const result = yield* generateTextMetadata(
          job,
          telemetry,
          aiTranscript
        );
        return {
          ...result,
          aiTranscript,
          confidence: 0.85,
        } satisfies Generated;
      }
      const title =
        card.fileMetadata?.fileName ||
        (typeof card.content === "string" ? card.content : undefined);
      // The frame's description doesn't read the transcript, so neither waits
      // for the other: a transcript alone can take 20 seconds. A failed
      // description still lets the transcript end, so the step's retry doesn't
      // find the renderer on this same file.
      const [description, aiTranscript] = yield* Effect.all(
        [
          Effect.result(
            generateImageMetadataForStoredKey(job, card.thumbnailKey, title, {
              telemetry,
            })
          ),
          transcribe,
        ],
        { concurrency: "unbounded" }
      );
      if (Result.isFailure(description)) {
        return yield* Effect.fail(description.failure);
      }
      const described = description.success;
      return {
        ...described,
        aiTranscript,
        confidence: 0.88,
        ocrChecked: described.ocrChecked,
        visualStyles:
          described.visualStyles ??
          extractVisualStylesFromTags(described.aiTags),
      } satisfies Generated;
    }
    case "audio": {
      if (!card.fileKey) {
        return empty;
      }
      const { transcript } = yield* processAudioCard(job, telemetry, loaded);
      if (!transcript) {
        return empty;
      }
      const result = yield* generateTextMetadata(job, telemetry, transcript);
      return {
        ...result,
        aiTranscript: transcript,
        confidence: 0.85,
      } satisfies Generated;
    }
    case "link": {
      const captions = yield* videoCaptions(job, card);
      const content = buildLinkContentParts(
        card,
        yield* linkSiteSummary(job, loaded),
        captions?.text
      ).join("\n");
      if (!content.trim()) {
        return captions ? { ...empty, aiTranscript: captions.text } : empty;
      }
      const result = yield* generateLinkMetadata(
        job,
        telemetry,
        content,
        card.url || card.content
      );
      return {
        ...result,
        confidence: 0.9,
        ...(captions ? { aiTranscript: captions.text } : {}),
      } satisfies Generated;
    }
    case "document": {
      const contentParts: string[] = [];
      let aiOcrText = "";
      let ocrChecked = false;
      const fileName = card.fileMetadata?.fileName;
      if (fileName) {
        contentParts.push(fileName);
      }
      if (card.fileKey && fileName) {
        const format = inferFileFormat({
          fileName,
          mimeType: card.fileMetadata?.mimeType,
        });
        if (format) {
          const extracted = yield* extractFileTextForKey(
            job,
            card.fileKey,
            format,
            card
          );
          if (extracted.text) {
            contentParts.push(extracted.text);
            yield* keepDocumentText(job, loaded, extracted);
          }
          if (format.kind === "pdf") {
            const scanText = isScannedPdf(extracted)
              ? yield* readScan(job, card.fileKey, options)
              : "";
            aiOcrText = scanText ?? "";
            if (aiOcrText) {
              contentParts.push(aiOcrText);
            }
            ocrChecked = scanText !== null;
          }
        }
      }
      if (card.content?.trim()) {
        contentParts.push(card.content);
      }
      const content = contentParts.join("\n");
      if (!content.trim()) {
        return empty;
      }
      const result = yield* generateTextMetadata(job, telemetry, content);
      return {
        ...result,
        confidence: 0.85,
        ocrChecked,
        ...(aiOcrText ? { aiOcrText } : {}),
      } satisfies Generated;
    }
    case "palette": {
      const content = paletteText(card);
      if (!content.trim()) {
        return empty;
      }
      const result = yield* generateTextMetadata(job, telemetry, content);
      return { ...result, confidence: 0.9 } satisfies Generated;
    }
    default:
      return empty;
  }
});

const completeWithoutAi = Effect.fn(function* (
  job: CardJob,
  read: Pick<Generated, "aiOcrText" | "ocrChecked"> = {}
) {
  yield* cardWrites(job).updateCardAI({
    aiTags: [],
    cardId: job.cardId,
    processingStatus: {
      metadata: stageCompleted(yield* Clock.currentTimeMillis, 0),
    },
    ...(read.aiOcrText ? { aiOcrText: read.aiOcrText } : {}),
    ...(read.ocrChecked
      ? { ocrCheckedAt: yield* Clock.currentTimeMillis }
      : {}),
  });
  return nothing("skipped");
});

const deferToBackfill = Effect.fn(function* (
  job: CardJob,
  options: MetadataOptions
) {
  if (options.restorePendingOnDefer) {
    yield* cardWrites(job).updateCardProcessing({
      cardId: job.cardId,
      onlyIfInProgress: true,
      processingStatus: { metadata: stagePending() },
    });
  }
  return nothing("deferred");
});

export const generateCardMetadata = Effect.fn(
  "cardProcessing.generateCardMetadata"
)(function* (
  job: CardJob,
  telemetry: WorkflowTelemetry,
  cardType: string | undefined,
  options: MetadataOptions
) {
  const loaded =
    options.markInProgress || options.held?.length
      ? yield* loadAndMark(
          job,
          options.markInProgress ? ["metadata"] : [],
          options.held
        )
      : yield* loadCard(job);
  if (!loaded) {
    return nothing("skipped");
  }
  const { card } = loaded;
  return yield* Effect.gen(function* () {
    if ((yield* call(() => job.deps.aiGate(job.origin.vault))) === "paused") {
      yield* Effect.logWarning(
        "[cardProcessing/metadata] AI paused (AI_PAUSED); deferring",
        { cardId: job.cardId }
      );
      return yield* deferToBackfill(job, options);
    }
    const type = cardType ?? card.type ?? "text";
    const attempt = yield* Effect.result(
      generateForType(job, telemetry, loaded, type, options)
    );
    if (Result.isFailure(attempt)) {
      const error = attempt.failure;
      if (
        !isAiMetadataDeferredError(error) ||
        (options.capacity === "retry" && isAiProviderCapacityError(error))
      ) {
        return yield* Effect.fail(error);
      }
      yield* Effect.logWarning(
        "[cardProcessing/metadata] AI metadata unavailable; deferring",
        { cardId: job.cardId, cardType: type }
      );
      return yield* deferToBackfill(job, options);
    }
    const {
      aiLanguage,
      aiOcrText,
      aiSummary,
      aiTags,
      aiTranscript,
      confidence,
      ocrChecked,
      visualStyles,
    } = attempt.success;
    if (
      aiTags.length === 0 &&
      !aiSummary &&
      !aiTranscript &&
      !visualStyles?.length
    ) {
      return yield* completeWithoutAi(job, { aiOcrText, ocrChecked });
    }
    const writesText = aiTags.length > 0 || Boolean(aiSummary);
    const language = writesText && aiLanguage ? { aiLanguage } : {};
    const saved = yield* saveCardAi(job, {
      cardId: job.cardId,
      processingStatus: {
        metadata: stageCompleted(yield* Clock.currentTimeMillis, confidence),
      },
      ...(aiTags.length > 0 ? { aiTags } : {}),
      ...(aiSummary ? { aiSummary } : {}),
      ...language,
      ...(aiTranscript ? { aiTranscript } : {}),
      ...(aiOcrText ? { aiOcrText } : {}),
      ...(ocrChecked ? { ocrCheckedAt: yield* Clock.currentTimeMillis } : {}),
      ...(isVisualStyleCardType(type) && visualStyles?.length
        ? { visualStyles }
        : {}),
    });
    if (saved === false) {
      return nothing("skipped");
    }
    return {
      ...language,
      aiPromptVersion: AI_METADATA_PROMPT_VERSION,
      aiTagsCount: aiTags.length,
      cardType: type,
      confidence,
      hasSummary: Boolean(aiSummary),
      hasTranscript: Boolean(aiTranscript),
      mode: "completed",
    } satisfies MetadataResult;
  }).pipe(withAiUsage({ cardId: job.cardId, userId: job.origin.vault }));
});
