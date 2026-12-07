import { parseCardLinkIds } from "@teak/shared/cardLinks";
import { cardDisplayTitle, cardPreviewText } from "@teak/shared/cardTitle";
import type { Doc } from "@teak/shared/model";
import { isLinkPrice } from "@teak/shared/price";
import type { CardListInclude } from "@teak/shared/publicApiContract";
import { isLowDetailScreenshot } from "@teak/shared/screenshotDetail";
import { isCardHidden } from "@teak/shared/tags";
import { cardAppUrl } from "@teak/shared/webRoutes";
import { and, desc, eq } from "drizzle-orm";
import { cardLinks, cards } from "../../vault/schema";
import { appBaseUrl } from "../appUrl";
import {
  type CardDoc,
  type CardWithUrls,
  mediaAspectRatio,
  readCardTranscript,
} from "../cards/finish";
import type { ReadContext, ReadEnv } from "../context";
import { documentFrom, documentsFrom } from "../documents";

// Cards as the public API returns them (`publicApi/http/serializers.ts`),
// with a single card's links and backlinks (`card/cardLinks.ts`) and the
// transcripts a list includes on request (`card/textContents.ts`).

const serializeLinkPrice = (price: unknown) =>
  isLinkPrice(price)
    ? { amount: price.amount, currency: price.currency ?? null }
    : null;

const serializeArchive = (card: CardWithUrls) =>
  card.pageArchive
    ? {
        bytes: card.pageArchive.bytes,
        capturedAt: card.pageArchive.capturedAt,
        kind: card.pageArchive.kind,
      }
    : null;

const serializeArticle = (card: CardWithUrls) =>
  card.article?.status === "ready"
    ? {
        byline: card.article.byline ?? null,
        extractedAt: card.article.extractedAt,
        key: card.article.textKey,
        lang: card.article.lang ?? null,
        readingMinutes: card.article.readingMinutes,
        title: card.article.title ?? null,
        truncated: card.article.truncated === true,
        wordCount: card.article.wordCount,
        // Signed links, which only a single card's answer carries.
        ...(card.articleUrl
          ? {
              imageUrls: card.articleImageUrls ?? [],
              textUrl: card.articleUrl,
            }
          : {}),
      }
    : null;

const EARLIEST_PUBLISHED_YEAR = 1990;
const PUBLISHED_FUTURE_TOLERANCE_MS = 36 * 60 * 60 * 1000;

/**
 * A link's publish date as an ISO time, or null when it can't be read, is
 * before 1990 or is more than a day and a half ahead: pages often carry a
 * placeholder or a wrong date, and the apps only format what this returns.
 */
export const plausiblePublishedAt = (
  value: unknown,
  now = Date.now()
): string | null => {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }
  const timestamp = Date.parse(value.trim());
  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp).getUTCFullYear() < EARLIEST_PUBLISHED_YEAR ||
    timestamp > now + PUBLISHED_FUTURE_TOLERANCE_MS
  ) {
    return null;
  }
  return new Date(timestamp).toISOString();
};

const sizeOf = (width?: number, height?: number) =>
  width && height ? { height, width } : null;

/**
 * The size of the image `linkPreviewImageUrl` shows (the chosen image's,
 * when the link has one) and of the screenshot, from a preview that worked.
 */
const serializeLinkImageSizes = (card: CardWithUrls) => {
  const preview = card.metadata?.linkPreview;
  const found = preview?.status === "success" ? preview : undefined;
  const override = card.hasThumbnailOverride
    ? card.thumbnailOverride
    : undefined;
  return {
    linkPreviewImageSize: override
      ? sizeOf(override.width, override.height)
      : sizeOf(found?.imageWidth, found?.imageHeight),
    screenshotLowDetail: isLowDetailScreenshot(preview),
    screenshotSize: sizeOf(found?.screenshotWidth, found?.screenshotHeight),
  };
};

/** What the apps' search on the device matches a card on, beside its text. */
const serializeSearchFacets = (card: CardWithUrls) => ({
  colorHexes: card.colorHexes ?? [],
  colorHues: card.colorHues ?? [],
  fileTextLength: card.extractedTextCharCount ?? null,
  hasFileText: card.hasExtractedText === true,
  hasOcrText: card.hasOcrText === true || Boolean(card.aiOcrText?.trim()),
  hasTranscript: card.aiTranscriptCharCount !== undefined,
  visualStyles: card.visualStyles ?? [],
});

const serializeDisplayMetadata = (card: CardWithUrls) => {
  const preview = card.metadata?.linkPreview;
  const category = card.metadata?.linkCategory;
  return {
    audioWaveform: card.fileMetadata?.waveform ?? null,
    fileDuration: card.fileMetadata?.duration ?? null,
    isDeleted: Boolean(card.isDeleted),
    linkPdfUrl: category?.pdfUrl ?? null,
    linkPreviewDescription: preview?.description ?? null,
    linkPreviewStatus: preview?.status ?? null,
    linkFacts:
      category?.facts?.map((fact) => ({
        label: fact.label,
        value: fact.value,
      })) ?? [],
    linkPreviewTitle: preview?.title ?? null,
    linkCategory: category?.category ?? null,
    linkPrice: serializeLinkPrice(category?.price),
    linkFaviconUrl: preview?.faviconUrl ?? null,
    fileWidth: card.fileMetadata?.width ?? null,
    fileHeight: card.fileMetadata?.height ?? null,
    colors:
      card.colors?.map((color) => ({
        hex: color.hex,
        ...(color.name ? { name: color.name } : {}),
      })) ?? [],
    linkAuthor: preview?.author ?? null,
    linkPreviewMedia: card.linkPreviewMedia ?? [],
    linkPublishedAt: plausiblePublishedAt(preview?.publishedAt),
    linkPublisher: preview?.publisher ?? null,
    linkSiteName: preview?.siteName ?? null,
    ...serializeLinkImageSizes(card),
    ...serializeSearchFacets(card),
    videoScrub:
      card.scrubUrl && card.fileMetadata?.scrub
        ? {
            frameHeight: card.fileMetadata.scrub.frameHeight,
            frameWidth: card.fileMetadata.scrub.frameWidth,
            frames: card.fileMetadata.scrub.frames,
            url: card.scrubUrl,
          }
        : null,
  };
};

/** How the apps title and size a card: the title Teak shows, the start of its text and its image's shape. */
const serializeDisplay = (card: CardWithUrls) => {
  const previewText = cardPreviewText(card as unknown as CardDoc);
  return {
    aspectRatio: mediaAspectRatio(card) ?? null,
    metadataTitleEdited: Boolean(card.metadataTitleEdited),
    previewText: previewText ?? null,
    title: cardDisplayTitle(card as unknown as CardDoc, previewText),
  };
};

const fileFields = (card: CardWithUrls) => ({
  fileExtension: card.fileMetadata?.extension ?? null,
  fileKind: card.fileMetadata?.kind ?? null,
  fileLanguage: card.fileMetadata?.language ?? null,
  fileName: card.fileMetadata?.fileName ?? null,
  filePreview: card.fileMetadata?.preview ?? null,
  fileSize: card.fileMetadata?.fileSize ?? null,
});

export interface CardLinkTarget {
  id: string;
  missing: boolean;
  title: string | null;
  type: CardDoc["type"] | null;
}

export interface CardLinks {
  backlinks: CardLinkTarget[];
  backlinksTruncated: boolean;
  links: CardLinkTarget[];
  linksTruncated: boolean;
}

/** `serializeCard`: one card, with its links on single-card answers. */
export const serializeCard = (
  env: ReadEnv,
  card: CardWithUrls,
  requestUrl: string,
  links?: CardLinks
) => ({
  aiSummary: card.aiSummary ?? null,
  aiTags: card.aiTags ?? [],
  aiTranscript: card.aiTranscript ?? null,
  appUrl: cardAppUrl(appBaseUrl(env, requestUrl), card._id),
  archive: serializeArchive(card),
  article: serializeArticle(card),
  compactUrl: card.compactUrl ?? null,
  content: card.content,
  ...serializeDisplayMetadata(card),
  ...serializeDisplay(card),
  createdAt: card.createdAt,
  detailUrl: card.detailUrl ?? null,
  fileUrl: card.fileUrl ?? null,
  fileExtension: card.fileMetadata?.extension ?? null,
  fileKind: card.fileMetadata?.kind ?? null,
  fileLanguage: card.fileMetadata?.language ?? null,
  fileName: card.fileMetadata?.fileName ?? null,
  filePreview: card.fileMetadata?.preview ?? null,
  fileSize: card.fileMetadata?.fileSize ?? null,
  id: card._id,
  imageExif: card.fileMetadata?.exif ?? null,
  archivedAt: card.archivedAt ?? null,
  highlightCount: card.highlightCount ?? 0,
  completedAt: card.completedAt ?? null,
  folderIds: card.folderIds ?? [],
  isArchived: Boolean(card.isArchived),
  isFavorited: Boolean(card.isFavorited),
  isHidden: isCardHidden(card),
  isPinned: card.pinPosition !== undefined,
  linkPreviewImageUrl: card.linkPreviewImageUrl ?? null,
  metadataDescription: card.metadataDescription ?? null,
  metadataStatus: card.metadataStatus ?? null,
  metadataTitle: card.metadataTitle ?? null,
  mimeType: card.fileMetadata?.mimeType ?? null,
  notes: card.notes ?? null,
  processingStatus: card.processingStatus ?? null,
  savedAt: card.savedAt ?? card.createdAt,
  screenshotUrl: card.screenshotUrl ?? null,
  sourceTitle: card.sourceTitle ?? null,
  sourceUrl: card.sourceUrl ?? null,
  tags: card.tags ?? [],
  placeholderUrl: card.placeholderUrl ?? null,
  thumbnailUrl: card.thumbnailUrl ?? null,
  thumbnailOverridden: Boolean(card.thumbnailOverride),
  type: card.type,
  updatedAt: card.updatedAt,
  url: card.url ?? null,
  ...(links ?? {}),
});

/** `serializeListCard`: a list's card, with the parts `include` asks for. */
export const serializeListCard = (
  env: ReadEnv,
  card: CardWithUrls,
  requestUrl: string,
  include: Set<CardListInclude>
) => ({
  aiTags: card.aiTags ?? [],
  appUrl: cardAppUrl(appBaseUrl(env, requestUrl), card._id),
  ...serializeDisplay(card),
  completedAt: card.completedAt ?? null,
  createdAt: card.createdAt,
  folderIds: card.folderIds ?? [],
  highlightCount: card.highlightCount ?? 0,
  id: card._id,
  isArchived: Boolean(card.isArchived),
  isFavorited: Boolean(card.isFavorited),
  isHidden: isCardHidden(card),
  isPinned: card.pinPosition !== undefined,
  ...(card.matchedByMeaning ? { matchedByMeaning: true } : {}),
  metadataDescription: card.metadataDescription ?? null,
  metadataTitle: card.metadataTitle ?? null,
  savedAt: card.savedAt ?? card.createdAt,
  sourceTitle: card.sourceTitle ?? null,
  sourceUrl: card.sourceUrl ?? null,
  tags: card.tags ?? [],
  type: card.type,
  updatedAt: card.updatedAt,
  url: card.url ?? null,
  ...(include.has("content")
    ? {
        aiSummary: card.aiSummary ?? null,
        content: card.content,
        notes: card.notes ?? null,
      }
    : {}),
  ...(include.has("metadata")
    ? {
        mimeType: card.fileMetadata?.mimeType ?? null,
        ...fileFields(card),
        ...serializeDisplayMetadata(card),
        archive: serializeArchive(card),
        article: serializeArticle(card),
        compactUrl: card.compactUrl ?? null,
        detailUrl: card.detailUrl ?? null,
        fileUrl: card.fileUrl ?? null,
        linkPreviewImageUrl: card.linkPreviewImageUrl ?? null,
        placeholderUrl: card.placeholderUrl ?? null,
        screenshotUrl: card.screenshotUrl ?? null,
        thumbnailOverridden: Boolean(card.thumbnailOverride),
        thumbnailUrl: card.thumbnailUrl ?? null,
      }
    : {}),
  ...(include.has("processing")
    ? {
        aiTranscript: card.aiTranscript ?? null,
        metadataStatus: card.metadataStatus ?? null,
        processingStatus: card.processingStatus ?? null,
      }
    : {}),
});

/** `withTranscripts`: each card with its transcript, where it has one. */
export const withTranscripts = <T extends CardWithUrls>(
  ctx: Pick<ReadContext, "vault">,
  list: T[]
): T[] =>
  list.map((card) => {
    const transcript = readCardTranscript(ctx, card);
    return transcript === undefined
      ? card
      : { ...card, aiTranscript: transcript };
  });

const BACKLINK_SCAN_LIMIT = 500;
const API_LINK_LIMIT = 100;
const TITLE_LOOKUP_LIMIT = 100;

const readCard = (ctx: Pick<ReadContext, "vault">, id: string) =>
  documentFrom<CardDoc>(
    cards,
    ctx.vault.select().from(cards).where(eq(cards.id, id)).limit(1).values()
  );

/** `getCardLinksHandler`: a card's `[[…]]` links and the cards linking to it. */
export const loadCardLinks = (
  ctx: Pick<ReadContext, "vault">,
  card: CardDoc
): CardLinks => {
  const userId = card.userId;
  const titles = new Map<string, string | undefined>();
  const lookup = (rawId: string): string | undefined => {
    if (titles.has(rawId)) {
      return titles.get(rawId);
    }
    if (titles.size >= TITLE_LOOKUP_LIMIT) {
      return;
    }
    const target = readCard(ctx, rawId);
    const title =
      target && target.userId === userId && !target.isDeleted
        ? cardDisplayTitle(target)
        : undefined;
    titles.set(rawId, title);
    return title;
  };
  const linkedCard = (linked: CardDoc) => {
    const firstLine = (linked.content ?? "").trimStart().split(/\r?\n/, 1)[0];
    const found = new Map<string, string>();
    for (const id of parseCardLinkIds(firstLine)) {
      const title = lookup(id);
      if (title !== undefined) {
        found.set(id, title);
      }
    }
    return {
      id: linked._id,
      title: cardDisplayTitle(
        linked,
        cardPreviewText(linked, (title, id) => found.get(id) ?? title)
      ),
      type: linked.type,
    };
  };
  const ids = card.type === "text" ? parseCardLinkIds(card.content) : [];
  const links = ids.slice(0, API_LINK_LIMIT).map((rawId): CardLinkTarget => {
    const target = readCard(ctx, rawId);
    if (!target || target.userId !== userId || target.isDeleted) {
      return { id: rawId, missing: true, title: null, type: null };
    }
    return { ...linkedCard(target), missing: false };
  });
  const rows = documentsFrom<Doc<"cardLinks">>(
    cardLinks,
    ctx.vault
      .select()
      .from(cardLinks)
      .where(and(eq(cardLinks.toCardId, card._id)))
      .orderBy(desc(cardLinks.creationTime), desc(cardLinks.id))
      .limit(BACKLINK_SCAN_LIMIT)
      .values()
  );
  const visible = rows
    .filter((row) => row.userId === userId)
    .map((row) => readCard(ctx, row.fromCardId))
    .filter(
      (source): source is CardDoc =>
        source !== null &&
        source.userId === userId &&
        !source.isDeleted &&
        !isCardHidden(source)
    )
    .sort((left, right) => right.updatedAt - left.updatedAt);
  return {
    backlinks: visible
      .slice(0, API_LINK_LIMIT)
      .map((source) => ({ ...linkedCard(source), missing: false })),
    backlinksTruncated:
      visible.length > API_LINK_LIMIT || rows.length === BACKLINK_SCAN_LIMIT,
    links,
    linksTruncated: ids.length > API_LINK_LIMIT,
  };
};
