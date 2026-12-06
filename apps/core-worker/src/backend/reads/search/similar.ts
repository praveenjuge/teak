import type { SearchSimilarity } from "@teak/shared/search/qualifiers";
import { buildCardSearchText } from "@teak/shared/search/searchText";
import {
  SEMANTIC_MIN_SCORE,
  SIMILAR_CARDS_LIMIT,
  SIMILAR_MIN_SCORE,
} from "@teak/shared/search/semantic";
import { tokenizeSearchInput } from "@teak/shared/search/tokenization";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { cardEmbeddings } from "../../vault/schema";
import { appRead } from "../appApi";
import type { CardDoc } from "../cards/finish";
import type { ReadContext } from "../context";
import type { SemanticRanking } from "./caches";
import { loadCard, loadCardMap } from "./common";
import { movedTranscriptSearchText } from "./documentSearch";

// Cards like another card, or matching a mood, from a cached meaning
// ranking.

/**
 * `loadSimilarCards`: cards that pass `keep` and clear the floor, closest
 * first, up to 100.
 */
export const loadSimilarCards = (
  ctx: Pick<ReadContext, "vault">,
  options: {
    keep: (card: CardDoc, searchableText?: string) => boolean;
    ranking: SemanticRanking;
    readText?: (card: CardDoc) => string | undefined;
    similarity: SearchSimilarity;
    text: string;
    userId: string;
  }
): CardDoc[] => {
  const { similarity } = options;
  const words = tokenizeSearchInput(options.text).map((word) =>
    word.toLowerCase()
  );
  const readTranscript = movedTranscriptSearchText(ctx);
  const minScore =
    similarity.kind === "mood" ? SEMANTIC_MIN_SCORE : SIMILAR_MIN_SCORE;
  const anchorId = similarity.kind === "like" ? similarity.cardId : null;
  const seen = new Set<string>();
  const byScore = [...options.ranking].sort(
    (left, right) => right.score - left.score
  );
  const candidates = byScore.filter((match) => {
    if (
      match.score < minScore ||
      match.cardId === anchorId ||
      seen.has(match.cardId)
    ) {
      return false;
    }
    seen.add(match.cardId);
    return true;
  });
  const loaded = loadCardMap(
    ctx,
    candidates.map((match) => match.cardId)
  );
  const cards: CardDoc[] = [];
  for (const match of candidates) {
    if (cards.length >= SIMILAR_CARDS_LIMIT) {
      break;
    }
    const card = loaded.get(match.cardId);
    if (!card || card.userId !== options.userId) {
      continue;
    }
    const searchableText =
      options.readText?.(card) ??
      (words.length > 0 ? readTranscript(card) : undefined);
    if (!options.keep(card, searchableText)) {
      continue;
    }
    if (words.length > 0) {
      const text = (searchableText ?? buildCardSearchText(card)).toLowerCase();
      if (!words.every((word) => text.includes(word))) {
        continue;
      }
    }
    cards.push(card);
  }
  return cards;
};

const ANCHOR_TITLE_MAX = 300;

const anchorTitle = (card: CardDoc): string =>
  (
    (card.metadata?.linkPreview?.status === "success"
      ? card.metadata.linkPreview.title
      : undefined) ||
    card.metadataTitle ||
    card.fileMetadata?.fileName ||
    card.content?.trim().split("\n", 1)[0] ||
    card.url ||
    "Untitled card"
  ).slice(0, ANCHOR_TITLE_MAX);

/** `cards:similarAnchorSummary`: the card a "like" search starts from. */
export const similarAnchorSummary = appRead(
  z.strictObject({ cardId: z.string() }),
  (ctx, { cardId }) => {
    const card = ctx.teakUserId ? loadCard(ctx, cardId) : null;
    if (!card || card.userId !== ctx.teakUserId || card.isDeleted) {
      return { status: "unavailable" as const };
    }
    const [embedding] = ctx.vault
      .select({ hash: cardEmbeddings.hash })
      .from(cardEmbeddings)
      .where(eq(cardEmbeddings.cardId, card._id))
      .limit(1)
      .all();
    return {
      status:
        embedding?.hash === null || embedding?.hash === undefined
          ? "pending"
          : "ok",
      title: anchorTitle(card),
    };
  }
);
