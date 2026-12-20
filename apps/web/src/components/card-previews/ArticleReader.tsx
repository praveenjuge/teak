import "@/styles/typeset.css";
import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import {
  articleWordsBucket,
  parseArticleImageToken,
} from "@teak/shared/article";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { urlHostForDisplay } from "@teak/shared/utils/urlHost";
import { Effect } from "effect";
import type { RefObject } from "react";
import { createContext, useContext, useMemo, useRef, useState } from "react";
import { ResilientMediaImage } from "@/components/media";
import { getFaviconUrl } from "@/components/media/SiteFavicon";
import { EffectView } from "@/components/ui/EffectView";
import type { CardHighlightsControl } from "@/hooks/useCardHighlights";
import { type ClientCard, processingStage } from "@/lib/cardTypes";
import { US_ENGLISH_LOCALE } from "@/lib/englishTranslators";
import { openCardLink, opensThroughLinkCheck } from "@/lib/openCardLink";
import { useScoped } from "@/lib/scoped";
import { cn } from "@/lib/utils";
import {
  ArticleHighlights,
  type HighlightJump,
  type ReaderHighlightControls,
} from "./ArticleHighlights";
import {
  ArticleFooter,
  ArticleHeading,
  ArticleMessage,
  ArticleSkeleton,
  READING_COLUMN,
} from "./ArticleReaderView";
import {
  cachedFileTextPreview,
  requestFileTextPreview,
} from "./fileTextPreviewCache";
import {
  type MarkdownImage,
  type MarkdownRenderOptions,
  renderMarkdownTokens,
} from "./MarkdownRenderer";
import { useMarkdownTokens } from "./offThread";

/**
 * The attribute on the reader's root `<article>`. Phase 8's highlight layer
 * finds the reader by it, then the article body (`ARTICLE_BODY_ATTRIBUTE`),
 * whose text is the Markdown as the reader renders it: the header, title and
 * footer sit outside the body, so offsets into its text never count them.
 */
export const ARTICLE_READER_ATTRIBUTE = "data-article-reader";
export const ARTICLE_BODY_ATTRIBUTE = "data-article-body";

const ARTICLE_MAX_BYTES = 2.5 * 1024 * 1024;

export type ArticleReaderState =
  | { kind: "ready" }
  | { kind: "preparing" }
  | { kind: "failed" }
  | { kind: "none" };

export const articleReaderState = (
  card: Pick<ClientCard, "article" | "processingStatus" | "type">
): ArticleReaderState => {
  if (card.type !== "link") {
    return { kind: "none" };
  }
  if (card.article) {
    return { kind: "ready" };
  }
  const stage = processingStage(card, "article")?.status;
  if (stage === "pending" || stage === "in_progress") {
    return { kind: "preparing" };
  }
  return stage === "failed" ? { kind: "failed" } : { kind: "none" };
};

const useArticleMarkdown = (
  textKey: string | undefined,
  url: string | undefined
) => {
  const cached = textKey ? cachedFileTextPreview(textKey) : undefined;
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    markdown: string | null;
  } | null>(null);
  const retry = () => {
    setLoaded(null);
    setAttempt((count) => count + 1);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` loads the article again after a failure
  useScoped(
    () =>
      !(textKey && url) || cachedFileTextPreview(textKey) !== undefined
        ? Effect.void
        : requestFileTextPreview({
            cacheKey: textKey,
            fileUrl: url,
            maxBytes: ARTICLE_MAX_BYTES,
          }).pipe(
            Effect.orElseSucceed(() => null),
            Effect.flatMap((markdown) =>
              Effect.sync(() => setLoaded({ key: textKey, markdown }))
            ),
            Effect.forkScoped
          ),
    [textKey, url, attempt]
  );

  if (!textKey) {
    return { retry, status: "missing" as const };
  }
  if (cached !== undefined) {
    return { markdown: cached, retry, status: "ready" as const };
  }
  if (loaded?.key !== textKey) {
    return { retry, status: "loading" as const };
  }
  return loaded.markdown === null
    ? { retry, status: "error" as const }
    : { markdown: loaded.markdown, retry, status: "ready" as const };
};

interface ArticleReaderProps {
  card: ClientCard;
  highlightControlsRef?: RefObject<ReaderHighlightControls | null>;
  highlightJump?: HighlightJump | null;
  highlights?: CardHighlightsControl;
  onRetry?: () => void;
  retrying?: boolean;
  title?: string;
}

const NO_IMAGES: readonly string[] = [];

interface ReaderImages {
  cardId: string;
  imageUrls: readonly string[];
}

const ReaderImagesContext = createContext<ReaderImages>({
  cardId: "",
  imageUrls: NO_IMAGES,
});

function ReaderImage({ alt, src, title: caption }: MarkdownImage) {
  const { cardId, imageUrls } = useContext(ReaderImagesContext);
  // Only the article's own images: a reference to an image it doesn't have,
  const index = parseArticleImageToken(src);
  const url = index === null ? undefined : imageUrls[index];
  if (!url || index === null) {
    return null;
  }
  return (
    <span className="reader-figure">
      <ResilientMediaImage
        alt={alt}
        cardId={cardId}
        className="h-auto w-full rounded-lg"
        loading="lazy"
        src={url}
      />
      {caption ? <span className="reader-caption">{caption}</span> : null}
    </span>
  );
}

const READER_RENDER_OPTIONS: MarkdownRenderOptions = {
  demoteH1: true,
  image: (image) => <ReaderImage {...image} />,
  link: ({ children, href }) => (
    <a href={href} rel="noopener noreferrer" target="_blank">
      {children}
    </a>
  ),
  table: (table) => <div className="reader-table">{table}</div>,
};

/**
 * The Read tab: a link's article in one typographic default. It renders
 * the extracted Markdown, never the page's HTML: GFM, the article's own
 * images, and links only over http, https and mailto.
 */
export function ArticleReader({
  card,
  highlights,
  highlightControlsRef,
  highlightJump,
  onRetry,
  retrying,
  title: fallbackTitle,
}: ArticleReaderProps) {
  const t = useTranslations("cardPreviews.reader");
  const tc = useTranslations("common");
  const locale = useIntlLocale(US_ENGLISH_LOCALE);
  const state = articleReaderState(card);
  const article = card.article ?? undefined;
  const loaded = useArticleMarkdown(article?.key, article?.textUrl);
  const imageUrls = article?.imageUrls ?? NO_IMAGES;
  const title = article?.title ?? fallbackTitle;
  const rootRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const category = card.linkCategory ?? "none";
  const wordCount = article?.wordCount;
  const opened = loaded.status === "ready";
  useScoped(
    () =>
      Effect.sync(() => {
        if (opened && wordCount !== undefined) {
          captureEvent("reader_opened", {
            category,
            surface: "modal",
            words_bucket: articleWordsBucket(wordCount),
          });
        }
      }),
    [opened, wordCount, category]
  );

  const markdown = loaded.status === "ready" ? loaded.markdown : undefined;
  const tokens = useMarkdownTokens(markdown);
  const body = useMemo(
    () =>
      tokens === undefined
        ? null
        : renderMarkdownTokens(tokens, {
            ...READER_RENDER_OPTIONS,
            openingTitle: title,
          }),
    [tokens, title]
  );
  const images = useMemo<ReaderImages>(
    () => ({ cardId: card.id, imageUrls }),
    [card.id, imageUrls]
  );

  if (state.kind === "none") {
    return null;
  }
  if (
    state.kind === "preparing" ||
    (state.kind === "ready" &&
      (loaded.status === "loading" ||
        (loaded.status === "ready" && body === null)))
  ) {
    const note = state.kind === "preparing" ? t("preparing") : null;
    return (
      <EffectView
        component={ArticleSkeleton}
        key="skeleton"
        props={{ label: note ?? t("loading"), note }}
      />
    );
  }
  if (state.kind === "failed" || loaded.status !== "ready" || !article) {
    const failed = state.kind === "failed";
    const retry = failed ? onRetry : loaded.retry;
    return (
      <EffectView
        component={ArticleMessage}
        onEmit={retry}
        props={{
          message: t(failed ? "failed" : "loadFailed"),
          retry: retry ? tc("tryAgain") : null,
          disabled: failed && Boolean(retrying),
        }}
      />
    );
  }

  const host = urlHostForDisplay(card.url);
  const savedAt = card.archive?.capturedAt ?? card.savedAt ?? card.createdAt;
  const date = new Date(savedAt).toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const facts = [
    host,
    article.byline,
    t("minutes", { minutes: Math.max(1, article.readingMinutes) }),
  ].filter((fact): fact is string => Boolean(fact));

  return (
    // The title and the body each take their own text's direction: the
    // header's site name is Latin, so one `dir="auto"` on the whole article
    // would read an Arabic article left to right.
    <article
      className={cn(READING_COLUMN, "relative")}
      lang={article.lang ?? undefined}
      ref={rootRef}
      {...{ [ARTICLE_READER_ATTRIBUTE]: card.id }}
    >
      <EffectView
        component={ArticleHeading}
        props={{
          title: title ?? null,
          host: host ?? null,
          icon: getFaviconUrl(host) ?? null,
          facts,
        }}
      />
      <div
        className="typeset typeset-reader mt-6"
        dir="auto"
        ref={bodyRef}
        {...{ [ARTICLE_BODY_ATTRIBUTE]: "" }}
      >
        <ReaderImagesContext.Provider value={images}>
          {body}
        </ReaderImagesContext.Provider>
      </div>
      {highlights ? (
        <ArticleHighlights
          articleKey={article.key ?? ""}
          bodyRef={bodyRef}
          control={highlights}
          controlsRef={highlightControlsRef}
          jump={highlightJump}
          rootRef={rootRef}
          version={`${article.key}:${imageUrls.length}:${title ?? ""}`}
        />
      ) : null}
      <EffectView
        component={ArticleFooter}
        onEmit={() => openCardLink(card)}
        props={{
          shortened: article.truncated ? t("shortened") : null,
          href: sanitizeExternalUrl(card.url) ?? null,
          archived: opensThroughLinkCheck(card),
          savedFrom: t.markup("savedFrom", {
            date,
            host: host ?? "",
            link: (chunks) => `{link}${chunks}{link}`,
          }),
        }}
      />
    </article>
  );
}
