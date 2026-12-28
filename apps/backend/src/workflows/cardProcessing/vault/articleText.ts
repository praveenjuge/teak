import {
  type ARTICLE_FAILURE_REASONS,
  ARTICLE_IMAGE_ROLE,
  ARTICLE_MAX_IMAGES,
  ARTICLE_TEXT_ROLE,
  articleObjectDigest,
  articleSkipReason,
  articleWordsBucket,
  isArticleObjectKey,
  readingMinutes,
} from "@teak/shared/text/article";
import {
  mergeProcessingStages,
  stageCompleted,
  stageFailed,
  stageInProgress,
} from "@teak/shared/cards/processingStatus";
import { Effect } from "effect";
import { deleteArticleTextRow } from "../../../backend/cards/cardRows";
import { patchCard } from "../../../backend/cards/cardWrites";
import type { Doc } from "../../../backend/documents/model";
import type { ReadError } from "../../../backend/reads/appApi";
import { cards } from "../../../backend/vault/schema";
import { refuse, type WriteContext } from "../../../backend/writes/context";
import {
  queueBackendEvent,
  queueObjectDeletion,
} from "../../../backend/writes/outbox";
import { searchPrefix } from "../../../storage/documentText";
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
const queueReplacedKeys = Effect.fnUntraced(function* (
  ctx: WriteContext,
  previous: string[],
  kept: string[]
) {
  const keep = new Set(kept);
  yield* queueObjectDeletion(
    ctx,
    previous.filter((key) => !keep.has(key))
  );
});

const clearedArticleText = (card: CardDoc) =>
  card.documentTextKey === undefined ||
  card.documentTextKey === readyArticle(card)?.textKey
    ? {
        documentTextKey: undefined,
        hasExtractedText: undefined,
        extractedTextCharCount: undefined,
      }
    : {};

const assertOwnArticleKeys = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc,
  textKey: string,
  imageKeys: string[]
) {
  const prefix = ownerKeyPrefix(ctx, ctx.teakUserId);
  if (
    !isArticleObjectKey(textKey, prefix, card.id, ARTICLE_TEXT_ROLE) ||
    imageKeys.length > ARTICLE_MAX_IMAGES ||
    imageKeys.some(
      (key) => !isArticleObjectKey(key, prefix, card.id, ARTICLE_IMAGE_ROLE)
    )
  ) {
    return yield* Effect.fail(
      refuse("INVALID_STORAGE_KEY", "The article is outside the card's storage")
    );
  }
});

const completeArticleStage = (ctx: WriteContext, card: CardDoc) =>
  patchCard(ctx, card.id, {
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

export const saveArticleText = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: SaveArticleTextArgs
): Effect.fn.Return<boolean, ReadError> {
  const card = yield* ctx.docs.get<CardDoc>(cards, args.cardId);
  if (!card || ctx.account.deleting) {
    if (!card) {
      yield* queueObjectDeletion(ctx, [
        args.textKey,
        ...args.article.imageKeys,
      ]);
    }
    return false;
  }
  yield* assertOwnArticleKeys(ctx, card, args.textKey, args.article.imageKeys);
  const current = readyArticle(card);
  if (
    current &&
    articleSkipReason(card) === "frozen" &&
    articleObjectDigest(current.textKey) !== articleObjectDigest(args.textKey)
  ) {
    yield* queueReplacedKeys(
      ctx,
      [args.textKey, ...args.article.imageKeys],
      articleKeys(current)
    );
    yield* completeArticleStage(ctx, card);
    return false;
  }
  const now = ctx.now;
  yield* writeTextRow(ctx, yield* textRowOf(ctx, card.id, "article"), {
    cardId: card.id,
    kind: "article",
    text: searchPrefix(args.searchText),
    sourceKey: args.textKey,
    charCount: args.charCount,
    truncated: args.truncated,
  });
  const imageKeys = [...args.article.imageKeys];
  yield* queueReplacedKeys(
    ctx,
    [
      ...articleKeys(current),
      ...(card.documentTextKey ? [card.documentTextKey] : []),
    ],
    [args.textKey, ...imageKeys]
  );
  const wordCount = Math.max(0, Math.round(args.article.wordCount));
  yield* patchCard(ctx, card.id, {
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
    yield* queueHighlightAnchoring(ctx, card.id);
  }
  yield* queueBackendEvent(ctx, "article_extracted", ctx.teakUserId, {
    outcome: "article",
    words_bucket: articleWordsBucket(wordCount),
  });
  return true;
});

export const recordNoArticle = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardId, wordCount }: { cardId: string; wordCount?: number }
): Effect.fn.Return<boolean> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || ctx.account.deleting) {
    return false;
  }
  const previous = readyArticle(card);
  if (previous && articleSkipReason(card) === "frozen") {
    yield* completeArticleStage(ctx, card);
    return false;
  }
  if (previous) {
    yield* deleteArticleTextRow(ctx, card.id);
    yield* queueReplacedKeys(ctx, articleKeys(previous), []);
  }
  const now = ctx.now;
  yield* patchCard(ctx, card.id, {
    ...(previous ? clearedArticleText(card) : {}),
    article: { status: "none", extractedAt: now },
    processingStatus: mergeProcessingStages(card.processingStatus, {
      article: stageCompleted(now),
    }),
    updatedAt: now,
  });
  yield* queueBackendEvent(ctx, "article_extracted", ctx.teakUserId, {
    outcome: "none",
    words_bucket: articleWordsBucket(wordCount ?? 0),
  });
  return true;
});

/**
 * `markArticleStage`: in progress, failed, or done with nothing to read (a
 * link without a saved copy). A failure never fails the card.
 */
export const markArticleStage = Effect.fnUntraced(function* (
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
): Effect.fn.Return<boolean> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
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
  yield* patchCard(ctx, cardId, {
    processingStatus: mergeProcessingStages(card.processingStatus, {
      article: stage,
    }),
  });
  if (status === "failed") {
    yield* queueBackendEvent(ctx, "article_extracted", ctx.teakUserId, {
      outcome: "failed",
      words_bucket: articleWordsBucket(0),
    });
  }
  return true;
});

export const saveArticleSummary = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { aiSummary, cardId }: { aiSummary: string; cardId: string }
): Effect.fn.Return<boolean> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  const summary = aiSummary.trim();
  if (!(card && summary && readyArticle(card)) || ctx.account.deleting) {
    return false;
  }
  if (card.aiSummary === summary) {
    return true;
  }
  return yield* patchCard(ctx, cardId, {
    aiSummary: summary,
    updatedAt: ctx.now,
  });
});
