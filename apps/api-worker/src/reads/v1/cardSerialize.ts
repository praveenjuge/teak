import type { Doc } from "@teak/convex/_generated/dataModel";
import { parseCardLinkIds } from "@teak/convex/shared/cardLinks";
import {
  cardDisplayTitle,
  cardPreviewText,
} from "@teak/convex/shared/cardTitle";
import { isLocalDevelopmentHostname } from "@teak/convex/shared/localHosts";
import { isLinkPrice } from "@teak/convex/shared/price";
import type { CardListInclude } from "@teak/convex/shared/publicApiContract";
import { isCardHidden } from "@teak/convex/shared/tags";
import { cardAppUrl } from "@teak/convex/shared/webRoutes";
import { and, desc, eq } from "drizzle-orm";
import { cardLinks, cards } from "../../vault/schema";
import {
  type CardDoc,
  type CardWithUrls,
  readCardTranscript,
} from "../cards/finish";
import type { ReadContext, ReadEnv } from "../context";
import { documentFrom, documentsFrom } from "../documents";

// Cards as the public API returns them (`publicApi/http/serializers.ts`),
// with a single card's links and backlinks (`card/cardLinks.ts`) and the
// transcripts a list includes on request (`card/textContents.ts`).

const APP_PROD_URL = "https://app.teakvault.com";
const DEFAULT_TEAK_DEV_APP_URL = "http://localhost:3000";

const isTeakHost = (hostname: string) =>
  hostname === "teakvault.com" || hostname.endsWith(".teakvault.com");

const selfHostedAppUrl = (env: ReadEnv): string | undefined => {
  const raw = env.SITE_URL?.trim();
  if (!raw) {
    return;
  }
  try {
    const url = new URL(raw);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !isTeakHost(url.hostname)
      ? url.origin
      : undefined;
  } catch {
    // A SITE_URL that isn't a URL names no app.
  }
};

/** `resolveTeakDevAppUrl` (devUrls.ts): the dev app's origin, no slash. */
const devAppUrl = (env: ReadEnv): string => {
  const url = new URL(env.TEAK_DEV_APP_URL?.trim() || DEFAULT_TEAK_DEV_APP_URL);
  url.pathname = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
};

/** `getAppBaseUrl`: the web app a card's `appUrl` opens. */
export const appBaseUrl = (env: ReadEnv, requestUrl: string): string => {
  const { hostname } = new URL(requestUrl);
  if (
    isLocalDevelopmentHostname(hostname) ||
    env.TEAK_DEV_DEPLOYMENT === "true"
  ) {
    return devAppUrl(env);
  }
  return selfHostedAppUrl(env) ?? APP_PROD_URL;
};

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
        readingMinutes: card.article.readingMinutes,
        wordCount: card.article.wordCount,
      }
    : null;

const serializeDisplayMetadata = (card: CardWithUrls) => {
  const preview = card.metadata?.linkPreview;
  const category = card.metadata?.linkCategory;
  return {
    audioWaveform: card.fileMetadata?.waveform ?? null,
    isDeleted: Boolean(card.isDeleted),
    linkPreviewDescription: preview?.description ?? null,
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
    linkPublishedAt: preview?.publishedAt ?? null,
    linkPublisher: preview?.publisher ?? null,
    linkSiteName: preview?.siteName ?? null,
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
  completedAt: card.completedAt ?? null,
  createdAt: card.createdAt,
  folderIds: card.folderIds ?? [],
  highlightCount: card.highlightCount ?? 0,
  id: card._id,
  isArchived: Boolean(card.isArchived),
  isFavorited: Boolean(card.isFavorited),
  isHidden: isCardHidden(card),
  isPinned: card.pinPosition !== undefined,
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
