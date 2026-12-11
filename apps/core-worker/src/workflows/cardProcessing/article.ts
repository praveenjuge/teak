import {
  ARTICLE_SUMMARY_INPUT_CHARS,
  ARTICLE_SUMMARY_MIN_WORDS,
  type ArticleFailureReason,
  type ArticleSkip,
  articleImageObjectKey,
  articleObjectDigest,
  articlePlainText,
  articleSkipReason,
  articleTextObjectKey,
} from "@teak/shared/article";
import { searchPrefix } from "@teak/shared/documentText";
import { sha256Hex } from "@teak/shared/files/hash";
import { filesCardKeyPrefix } from "@teak/shared/files/storage";
import { Effect } from "effect";
import { withAiUsage } from "../../ai/aiUsage";
import { FilesBucket } from "../../services";
import { exponentialStep, type StepConfig } from "../runtime";
import { call, StepFailed } from "../step";
import type { WorkflowTelemetry } from "../telemetry";
import { generateLinkMetadata } from "./aiMetadata";
import {
  type CardJob,
  cardWrites,
  ensureObjectsOwnership,
  loadCard,
} from "./context";
import { buildLinkContentParts } from "./metadata";

/**
 * Two retries, 20 seconds apart: what fails here is storage or a busy
 * isolate, not the page. A page that isn't an article is a result.
 */
export const EXTRACT_ARTICLE_STEP: StepConfig = {
  retries: { backoff: "constant", delay: "20 seconds", limit: 2 },
  timeout: "5 minutes",
};

/** The summary step: the AI provider's capacity is what fails it. */
export const SUMMARIZE_ARTICLE_STEP = exponentialStep(4, 30_000);

export type ArticleOutcome =
  | { reason: ArticleSkip | "card_missing"; status: "skipped" }
  | { reason: ArticleFailureReason; status: "failed" }
  | { status: "none"; wordCount: number }
  | { status: "extracted"; wordCount: number };

const markStage = (
  job: CardJob,
  status: "completed" | "failed" | "in_progress",
  reason?: ArticleFailureReason
) =>
  cardWrites(job).markArticleStage({
    cardId: job.cardId,
    status,
    ...(reason ? { reason } : {}),
  });

export const markArticleFailed = Effect.fn("cardProcessing.markArticleFailed")(
  function* (job: CardJob) {
    const loaded = yield* loadCard(job);
    const status = loaded?.card.processingStatus?.article?.status;
    if (status === "pending" || status === "in_progress") {
      yield* markStage(job, "failed", "extract_error");
    }
    return null;
  }
);

const fromBase64 = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

/**
 * The "extract article" step: the article in the link's saved copy, as
 * Markdown and WebP images under keys named by their content, so extracting
 * the same copy again writes and keeps the same objects. Each object is
 * registered to the account before it is written; `saveArticleText` then
 * records them and queues the old article's objects it no longer uses.
 */
export const extractArticle = Effect.fn("cardProcessing.extractArticle")(
  function* (job: CardJob) {
    const loaded = yield* loadCard(job);
    if (!loaded) {
      return { reason: "card_missing", status: "skipped" } as ArticleOutcome;
    }
    const { card } = loaded;
    const skip = articleSkipReason(card, { refresh: job.refresh });
    if (skip) {
      const stage = card.processingStatus?.article?.status;
      if (
        skip !== "already_extracted" &&
        (stage === "pending" || stage === "in_progress")
      ) {
        yield* markStage(job, "completed");
      }
      return { reason: skip, status: "skipped" } as ArticleOutcome;
    }
    const archive = card.pageArchive as NonNullable<typeof card.pageArchive>;
    yield* markStage(job, "in_progress");
    const outcome = yield* job.deps.filesOp({
      op: "extract-article",
      params: { archiveKey: archive.storageKey, pageUrl: archive.sourceUrl },
    });
    if (outcome.kind === "declined") {
      return yield* new StepFailed({
        message: `extract_article_unavailable:${outcome.code}`,
      });
    }
    const result = outcome.data;
    if (result.kind === "missing") {
      yield* markStage(job, "failed", "archive_missing");
      return { reason: "archive_missing", status: "failed" } as ArticleOutcome;
    }
    if (result.kind === "none") {
      yield* cardWrites(job).recordNoArticle({
        cardId: job.cardId,
        wordCount: result.wordCount,
      });
      return { status: "none", wordCount: result.wordCount } as ArticleOutcome;
    }

    const prefix = filesCardKeyPrefix(loaded.keyPrefix, job.origin.vault);
    // Content the current article already stored keeps its key and isn't
    // written again. New content gets a key named for this run, so it never
    // reuses one an earlier run queued for deletion.
    const current = card.article?.status === "ready" ? card.article : null;
    const storedKey = (keys: string[], digest: string) =>
      keys.find((key) => articleObjectDigest(key) === digest);
    const textDigest = yield* call(() => sha256Hex(result.markdown));
    const textKey =
      storedKey(current ? [current.textKey] : [], textDigest) ??
      articleTextObjectKey(prefix, card._id, job.rev, textDigest);
    const images = yield* Effect.forEach(
      result.images,
      (image) => {
        const body = fromBase64(image.base64);
        return call(() => sha256Hex(body.buffer as ArrayBuffer)).pipe(
          Effect.map((digest) => ({
            body,
            key:
              storedKey(current?.imageKeys ?? [], digest) ??
              articleImageObjectKey(prefix, card._id, job.rev, digest),
          }))
        );
      },
      { concurrency: "unbounded" }
    );
    const stored = new Set(
      current ? [current.textKey, ...current.imageKeys] : []
    );
    const bucket = job.env.BUCKET;
    yield* ensureObjectsOwnership(
      job,
      job.origin.vault,
      [...images.map((image) => image.key), textKey].filter(
        (key) => !stored.has(key)
      )
    );
    for (const image of images) {
      if (!stored.has(image.key)) {
        yield* call(() =>
          bucket.put(image.key, image.body, {
            httpMetadata: { contentType: "image/webp" },
          })
        );
      }
    }
    if (!stored.has(textKey)) {
      yield* call(() =>
        bucket.put(textKey, result.markdown, {
          httpMetadata: { contentType: "text/markdown; charset=utf-8" },
        })
      );
    }
    const plainText = articlePlainText(result.markdown);
    yield* cardWrites(job).saveArticleText({
      article: {
        imageKeys: images.map((image) => image.key),
        wordCount: result.wordCount,
        ...(result.title ? { title: result.title } : {}),
        ...(result.byline ? { byline: result.byline } : {}),
        ...(result.lang ? { lang: result.lang } : {}),
      },
      cardId: job.cardId,
      charCount: Array.from(plainText).length,
      searchText: searchPrefix(plainText),
      textKey,
      truncated: result.truncated,
    });
    return {
      status: "extracted",
      wordCount: result.wordCount,
    } as ArticleOutcome;
  }
);

export type SummaryOutcome =
  | { status: "skipped"; reason: string }
  | { status: "summarized" };

/**
 * "summarize article": the link's summary written again from its article's
 * first 6,000 characters, for articles of 200 words or more. Tags stay; an
 * account with AI turned off or paused keeps the summary it has.
 */
export const summarizeArticle = Effect.fn("cardProcessing.summarizeArticle")(
  function* (job: CardJob, telemetry: WorkflowTelemetry) {
    const skipped = (reason: string): SummaryOutcome => ({
      reason,
      status: "skipped",
    });
    const loaded = yield* loadCard(job);
    const article = loaded?.card.article;
    if (!(loaded && article?.status === "ready")) {
      return skipped("no_article");
    }
    if (article.wordCount < ARTICLE_SUMMARY_MIN_WORDS) {
      return skipped("short");
    }
    const { card } = loaded;
    return yield* Effect.gen(function* () {
      const gate = yield* call(() => job.deps.aiGate(job.origin.vault));
      if (gate !== "allowed") {
        return skipped(`ai_${gate}`);
      }
      // Transient R2 errors are retried; a step rejects with R2's own error.
      const object = yield* FilesBucket.use((files) =>
        files.get(article.textKey)
      ).pipe(Effect.provide(FilesBucket.layer(job.env.BUCKET)));
      if (!object) {
        return skipped("article_missing");
      }
      const text = yield* call(() => new Response(object.body).text());
      const opening = articlePlainText(text).slice(
        0,
        ARTICLE_SUMMARY_INPUT_CHARS
      );
      const content = buildLinkContentParts(card, undefined, {
        kind: "article",
        text: opening,
      }).join("\n");
      if (!content.trim()) {
        return skipped("empty");
      }
      const generated = yield* generateLinkMetadata(
        job,
        telemetry,
        content,
        card.url || card.content
      );
      if (!generated.aiSummary.trim()) {
        return skipped("empty");
      }
      yield* cardWrites(job).saveArticleSummary({
        aiSummary: generated.aiSummary,
        cardId: job.cardId,
      });
      return { status: "summarized" } as SummaryOutcome;
    }).pipe(withAiUsage({ cardId: job.cardId, userId: job.origin.vault }));
  }
);
