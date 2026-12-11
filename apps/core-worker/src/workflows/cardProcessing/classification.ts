import type { CardType } from "@teak/shared/constants";
import {
  isCardTypeDecisionType,
  readCardTypeDecision,
} from "@teak/shared/files/decisions";
import { normalizeQuoteContent } from "@teak/shared/quoteFormatting";
import { isBareLinkContent } from "@teak/shared/utils/bareLink";
import { Effect } from "effect";
import {
  buildPaletteAnalysisText,
  colorsMatch,
  deterministicClassify,
  extractCardColors,
  toDbColor,
} from "./classificationRules";
import { type CardDoc, type CardJob, cardWrites, loadAndMark } from "./context";
import { runDecision } from "./decisions";

const MAX_PALETTE_COLORS = 12;

/**
 * What the card turned out to be. The stages it runs next come from its
 * type (`cardTypeStages`).
 */
export interface CompletedClassification {
  confidence: number;
  mode: "completed";
  type: CardType;
}

export type ClassificationResult =
  | CompletedClassification
  | { mode: "skipped" };

const reviewTextCardType = Effect.fn(function* (
  job: CardJob,
  card: CardDoc,
  heuristicQuote: boolean
) {
  const rules: { type: CardType; confidence: number } = heuristicQuote
    ? { type: "quote", confidence: 0.95 }
    : deterministicClassify(card);
  const rulesType = rules.type;
  if (!isCardTypeDecisionType(rulesType)) {
    return rules;
  }
  const result = yield* runDecision(job, {
    op: "decide-card-type",
    params: { content: card.content, rulesType },
    read: readCardTypeDecision,
    userId: job.origin.vault,
  });
  const decision = result?.decision;
  if (!decision) {
    return rules;
  }
  if (
    decision.type === "palette" &&
    extractCardColors(buildPaletteAnalysisText(card)).length === 0
  ) {
    return rules;
  }
  return {
    type: decision.type,
    confidence: decision.confidence,
  } satisfies { type: CardType; confidence: number };
});

const maybeUpdatePaletteColors = Effect.fn(function* (
  job: CardJob,
  card: CardDoc,
  normalizedType: CardType
) {
  if (normalizedType !== "palette") {
    return;
  }
  const colors = extractCardColors(
    buildPaletteAnalysisText(card),
    MAX_PALETTE_COLORS
  );
  if (colors.length === 0) {
    return;
  }
  const dbColors = colors.map(toDbColor);
  if (!colorsMatch(card.colors, dbColors)) {
    yield* cardWrites(job).updateCardColors({
      cardId: job.cardId,
      colors: dbColors,
    });
  }
});

const recordClassification = (
  job: CardJob,
  args: { confidence: number; type?: CardType }
) => cardWrites(job).recordClassification({ cardId: job.cardId, ...args });

const completed = (
  type: CardType,
  confidence: number
): CompletedClassification => ({ confidence, mode: "completed", type });

interface Classification {
  recorded: { confidence: number; type?: CardType };
  result: CompletedClassification;
}

const decideClassification = Effect.fn(function* (job: CardJob, card: CardDoc) {
  if (card.type === "quote" && !card.url && !card.fileKey) {
    const confidence = card.processingStatus?.classify?.confidence ?? 0.95;
    return {
      recorded: { confidence },
      result: completed("quote", confidence),
    } satisfies Classification;
  }

  const quoteNormalization = normalizeQuoteContent(card.content ?? "");
  const heuristicQuote =
    quoteNormalization.removedQuotes && !card.url && !card.fileKey;
  const reviewed =
    !(card.url || card.fileKey) && card.content?.trim()
      ? yield* reviewTextCardType(job, card, heuristicQuote)
      : null;
  if (reviewed ? reviewed.type === "quote" : heuristicQuote) {
    const quoteConfidence = reviewed?.confidence ?? 0.95;
    return {
      recorded: { confidence: quoteConfidence, type: "quote" },
      result: completed("quote", quoteConfidence),
    } satisfies Classification;
  }

  const { type: resultType, confidence: resultConfidence } =
    reviewed ?? deterministicClassify(card);

  // The same test the save made: text that is only the link, in any form.
  const urlOnlyCard =
    !!card.url &&
    !card.fileKey &&
    isBareLinkContent(
      typeof card.content === "string" ? card.content : "",
      card.url
    );

  const normalizedType: CardType =
    urlOnlyCard && resultType !== "link" ? "link" : resultType;
  const normalizedConfidence = Math.max(0, Math.min(resultConfidence, 1));

  const shouldForceLink = urlOnlyCard && card.type !== "link";
  const shouldUpdateType =
    shouldForceLink ||
    (normalizedType !== card.type && normalizedConfidence >= 0.6);

  return {
    recorded: shouldUpdateType
      ? { confidence: normalizedConfidence, type: normalizedType }
      : { confidence: normalizedConfidence },
    result: completed(normalizedType, normalizedConfidence),
  } satisfies Classification;
});

export const classifyCard = Effect.fn("cardProcessing.classifyCard")(function* (
  job: CardJob
) {
  const loaded = yield* loadAndMark(job, ["classify"]);
  if (!loaded) {
    return { mode: "skipped" } satisfies ClassificationResult;
  }
  const { recorded, result } = yield* decideClassification(job, loaded.card);
  yield* recordClassification(job, recorded);
  if (recorded.type) {
    yield* maybeUpdatePaletteColors(job, loaded.card, recorded.type);
  }
  return result;
});
