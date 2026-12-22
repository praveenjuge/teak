import type { SearchSimilarity } from "@teak/shared/search/qualifiers";
import { buildCardSearchText } from "@teak/shared/search/searchText";
import {
  SEMANTIC_MIN_SCORE,
  SIMILAR_CARDS_LIMIT,
  SIMILAR_MIN_SCORE,
} from "@teak/shared/search/semantic";
import { tokenizeSearchInput } from "@teak/shared/search/tokenization";
import { Effect, Schema } from "effect";
import type { CardDoc } from "../cards/finish";
import { appRead } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { vaultRows } from "../vault/vaultSql";
import type { SemanticRanking } from "./caches";
import { loadCard, loadCardMap } from "./common";
import { movedTranscriptSearchText } from "./documentSearch";

/**
 * `loadSimilarCards`: cards that pass `keep` and clear the floor, closest
 * first, up to 100.
 */
export const loadSimilarCards = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  options: {
    keep: (card: CardDoc, searchableText?: string) => boolean;
    ranking: SemanticRanking;
    readText?: (card: CardDoc) => Effect.Effect<string | undefined>;
    similarity: SearchSimilarity;
    text: string;
    userId: string;
  }
): Effect.fn.Return<CardDoc[]> {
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
  const loaded = yield* loadCardMap(
    ctx,
    candidates.map((match) => match.cardId)
  );
  const cards: CardDoc[] = [];
  for (const match of candidates) {
    if (cards.length >= SIMILAR_CARDS_LIMIT) {
      break;
    }
    const card = loaded.get(match.cardId);
    if (!card) {
      continue;
    }
    const searchableText =
      (options.readText ? yield* options.readText(card) : undefined) ??
      (words.length > 0 ? yield* readTranscript(card) : undefined);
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
});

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

export const similarAnchorSummary = appRead(
  Schema.Struct({ cardId: Schema.String }),
  Effect.fnUntraced(function* (ctx, { cardId }) {
    const card = ctx.teakUserId ? yield* loadCard(ctx, cardId) : null;
    if (!card || card.isDeleted) {
      return { status: "unavailable" as const };
    }
    const [embedding] = yield* vaultRows<{ hash: string | null }>(
      ctx.vault.sql<{
        hash: string | null;
      }>`SELECT hash FROM card_embeddings WHERE card_id = ${card._id} LIMIT 1`
    );
    return {
      status:
        embedding?.hash === null || embedding?.hash === undefined
          ? "pending"
          : "ok",
      title: anchorTitle(card),
    };
  })
);
