import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  ARTICLE_FAILURE_REASONS,
  ARTICLE_IMAGE_ROLE,
  ARTICLE_MAX_IMAGES,
  ARTICLE_TEXT_ROLE,
  articleObjectDigest,
  articleSkipReason,
  articleWordsBucket,
  isArticleObjectKey,
  readingMinutes,
} from "@teak/convex/shared/article";
import { searchPrefix } from "@teak/convex/shared/documentText";
import {
  mergeProcessingStages,
  stageCompleted,
  stageFailed,
  stageInProgress,
} from "@teak/convex/shared/processingStatus";
import { z } from "zod";
import { convexId } from "../../reads/appApi";
import { cards } from "../../vault/schema";
import { deleteArticleTextRow } from "../../writes/cards/cardRows";
import { patchCard } from "../../writes/cards/cardWrites";
import { refuse, type WriteContext } from "../../writes/context";
import { queueBackendEvent, queueObjectDeletion } from "../../writes/outbox";
import { type GatewayFunctions, gateway } from "../gateway";
import { queueHighlightAnchoring } from "./anchors";
import { ownerKeyPrefix } from "./linkMetadata";
import { textRowOf, writeTextRow } from "./textContents";

// A link's article, taken from its saved copy (`card/articleText.ts`): the
// single write path for a ready `cards.article`, its search text row, and
// the article stage. Article objects are named by their content, so an
// unchanged article keeps its keys and only the old ones the new article
// doesn't use are deleted.

type CardDoc = Doc<"cards">;
type ReadyArticle = Extract<
  NonNullable<CardDoc["article"]>,
  { status: "ready" }
>;

const readyArticle = (card: CardDoc): ReadyArticle | undefined =>
  card.article?.status === "ready" ? card.article : undefined;

const articleKeys = (article: ReadyArticle | undefined): string[] =>
  article ? [article.textKey, ...article.imageKeys] : [];

/** `queueReplacedKeys`: the old objects the new article doesn't use. */
const queueReplacedKeys = (
  ctx: WriteContext,
  previous: string[],
  kept: string[]
) => {
  const keep = new Set(kept);
  queueObjectDeletion(
    ctx,
    previous.filter((key) => !keep.has(key))
  );
};

const clearedArticleText = (card: CardDoc) =>
  card.documentTextKey === undefined ||
  card.documentTextKey === readyArticle(card)?.textKey
    ? {
        documentTextKey: undefined,
        hasExtractedText: undefined,
        extractedTextCharCount: undefined,
      }
    : {};

const assertOwnArticleKeys = (
  ctx: WriteContext,
  card: CardDoc,
  textKey: string,
  imageKeys: string[]
) => {
  const prefix = ownerKeyPrefix(ctx, card.userId);
  if (
    !isArticleObjectKey(textKey, prefix, card._id, ARTICLE_TEXT_ROLE) ||
    imageKeys.length > ARTICLE_MAX_IMAGES ||
    imageKeys.some(
      (key) => !isArticleObjectKey(key, prefix, card._id, ARTICLE_IMAGE_ROLE)
    )
  ) {
    throw refuse(
      "INVALID_STORAGE_KEY",
      "The article is outside the card's storage"
    );
  }
};

const completeArticleStage = (ctx: WriteContext, card: CardDoc) =>
  patchCard(ctx, card._id, {
    processingStatus: mergeProcessingStages(card.processingStatus, {
      article: stageCompleted(ctx.now),
    }),
  });

interface SaveArticleTextArgs {
  article: {
    byline?: string;
    imageKeys: string[];
    lang?: string;
    title?: string;
    wordCount: number;
  };
  cardId: string;
  charCount: number;
  searchText: string;
  textKey: string;
  truncated: boolean;
}

/** `saveArticleTextHandler`. */
export const saveArticleText = (
  ctx: WriteContext,
  args: SaveArticleTextArgs
): boolean => {
  const card = ctx.docs.get<CardDoc>(cards, args.cardId);
  if (!card || ctx.account.deleting) {
    if (!card) {
      queueObjectDeletion(ctx, [args.textKey, ...args.article.imageKeys]);
    }
    return false;
  }
  assertOwnArticleKeys(ctx, card, args.textKey, args.article.imageKeys);
  const current = readyArticle(card);
  if (
    current &&
    articleSkipReason(card) === "frozen" &&
    articleObjectDigest(current.textKey) !== articleObjectDigest(args.textKey)
  ) {
    queueReplacedKeys(
      ctx,
      [args.textKey, ...args.article.imageKeys],
      articleKeys(current)
    );
    completeArticleStage(ctx, card);
    return false;
  }
  const now = ctx.now;
  writeTextRow(ctx, textRowOf(ctx, card._id, "article"), {
    cardId: card._id,
    userId: card.userId,
    kind: "article",
    text: searchPrefix(args.searchText),
    sourceKey: args.textKey,
    charCount: args.charCount,
    truncated: args.truncated,
  });
  const imageKeys = [...args.article.imageKeys];
  queueReplacedKeys(
    ctx,
    [
      ...articleKeys(current),
      ...(card.documentTextKey ? [card.documentTextKey] : []),
    ],
    [args.textKey, ...imageKeys]
  );
  const wordCount = Math.max(0, Math.round(args.article.wordCount));
  patchCard(ctx, card._id, {
    article: {
      status: "ready",
      textKey: args.textKey,
      imageKeys,
      wordCount,
      readingMinutes: readingMinutes(wordCount),
      ...(args.article.title ? { title: args.article.title } : {}),
      ...(args.article.byline ? { byline: args.article.byline } : {}),
      ...(args.article.lang ? { lang: args.article.lang } : {}),
      ...(args.truncated ? { truncated: true as const } : {}),
      extractedAt: now,
    },
    documentTextKey: args.textKey,
    hasExtractedText: true,
    extractedTextCharCount: args.charCount,
    processingStatus: mergeProcessingStages(card.processingStatus, {
      article: stageCompleted(now),
    }),
    updatedAt: now,
  });
  if (card.hasHighlights) {
    queueHighlightAnchoring(ctx, card._id);
  }
  queueBackendEvent(ctx, "article_extracted", card.userId, {
    outcome: "article",
    words_bucket: articleWordsBucket(wordCount),
  });
  return true;
};

/** `recordNoArticle`: the saved copy holds no article. */
const recordNoArticle = (
  ctx: WriteContext,
  { cardId, wordCount }: { cardId: string; wordCount?: number }
): boolean => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || ctx.account.deleting) {
    return false;
  }
  const previous = readyArticle(card);
  if (previous && articleSkipReason(card) === "frozen") {
    completeArticleStage(ctx, card);
    return false;
  }
  if (previous) {
    deleteArticleTextRow(ctx, card._id);
    queueReplacedKeys(ctx, articleKeys(previous), []);
  }
  const now = ctx.now;
  patchCard(ctx, card._id, {
    ...(previous ? clearedArticleText(card) : {}),
    article: { status: "none", extractedAt: now },
    processingStatus: mergeProcessingStages(card.processingStatus, {
      article: stageCompleted(now),
    }),
    updatedAt: now,
  });
  queueBackendEvent(ctx, "article_extracted", card.userId, {
    outcome: "none",
    words_bucket: articleWordsBucket(wordCount ?? 0),
  });
  return true;
};

/**
 * `markArticleStage`: in progress, failed, or done with nothing to read (a
 * link without a saved copy). A failure never fails the card.
 */
const markArticleStage = (
  ctx: WriteContext,
  {
    cardId,
    reason,
    status,
  }: {
    cardId: string;
    reason?: (typeof ARTICLE_FAILURE_REASONS)[number];
    status: "completed" | "failed" | "in_progress";
  }
): boolean => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return false;
  }
  const current = card.processingStatus?.article;
  let stage = stageCompleted(ctx.now);
  if (status === "in_progress") {
    stage = stageInProgress(ctx.now, current);
  } else if (status === "failed") {
    stage = stageFailed(ctx.now, reason ?? "extract_error", current);
  }
  patchCard(ctx, cardId, {
    processingStatus: mergeProcessingStages(card.processingStatus, {
      article: stage,
    }),
  });
  if (status === "failed") {
    queueBackendEvent(ctx, "article_extracted", card.userId, {
      outcome: "failed",
      words_bucket: articleWordsBucket(0),
    });
  }
  return true;
};

/** `saveArticleSummary`: the AI's summary of a ready article. */
const saveArticleSummary = (
  ctx: WriteContext,
  { aiSummary, cardId }: { aiSummary: string; cardId: string }
): boolean => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  const summary = aiSummary.trim();
  if (!(card && summary && readyArticle(card)) || ctx.account.deleting) {
    return false;
  }
  if (card.aiSummary === summary) {
    return true;
  }
  return patchCard(ctx, cardId, { aiSummary: summary, updatedAt: ctx.now });
};

export const ARTICLE_TEXT_GATEWAY: GatewayFunctions = {
  "card/articleText:saveArticleText": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      textKey: z.string(),
      /** The article as plain text; the row keeps its first 32 KiB. */
      searchText: z.string(),
      charCount: z.number(),
      truncated: z.boolean(),
      article: z.strictObject({
        imageKeys: z.array(z.string()),
        wordCount: z.number(),
        title: z.string().optional(),
        byline: z.string().optional(),
        lang: z.string().optional(),
      }),
    }),
    saveArticleText,
    { guarded: true }
  ),
  "card/articleText:recordNoArticle": gateway.mutation(
    z.strictObject({ cardId: convexId(), wordCount: z.number().optional() }),
    recordNoArticle,
    { guarded: true }
  ),
  "card/articleText:markArticleStage": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      reason: z.enum(ARTICLE_FAILURE_REASONS).optional(),
      status: z.enum(["in_progress", "failed", "completed"]),
    }),
    markArticleStage,
    { guarded: true }
  ),
  "card/articleText:saveArticleSummary": gateway.mutation(
    z.strictObject({ cardId: convexId(), aiSummary: z.string() }),
    saveArticleSummary,
    { guarded: true }
  ),
};
