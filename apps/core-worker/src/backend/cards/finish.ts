import type { FilesImageRendition } from "@teak/shared/files/images";
import type { Doc } from "@teak/shared/model";
import { applyQuoteFormattingToList } from "@teak/shared/quoteFormatting";
import { asc, eq } from "drizzle-orm";
import { Effect } from "effect";
import type { ReadContext, ReadEnv } from "../reads/context";
import { documentsFrom } from "../reads/documents";
import { cardTextContents } from "../vault/schema";
import { type FilesNotConfigured, imageUrl, objectUrl } from "./fileUrls";

// The last step of every read that returns cards: sign each card's file links (full, grid or summary
// renditions), drop what a list doesn't show, and show quote cards without
// their quote marks.

export type CardDoc = Doc<"cards">;

export interface LinkPreviewMediaUrl {
  contentType?: string;
  height?: number;
  posterContentType?: string;
  posterHeight?: number;
  posterUrl?: string;
  posterWidth?: number;
  type: "image" | "video";
  url: string;
  width?: number;
}

export type CardWithUrls = Omit<
  CardDoc,
  "workflowArtifactKeys" | "aiOcrText"
> & {
  aiOcrText?: string;
  aiTranscript?: string;
  articleImageUrls?: string[];
  articleUrl?: string;
  compactUrl?: string;
  detailUrl?: string;
  fileUrl?: string;
  hasOcrText?: true;
  hasThumbnailOverride?: true;
  linkPreviewImageUrl?: string;
  linkPreviewMedia?: LinkPreviewMediaUrl[];
  matchedByMeaning?: true;
  placeholderUrl?: string;
  screenshotUrl?: string;
  scrubUrl?: string;
  thumbnailUrl?: string;
};

/** Signs a list's links; the search reads pass the size they show. */
export type AttachCardUrls = (
  env: ReadEnv,
  cards: CardDoc[]
) => Effect.Effect<CardWithUrls[], FilesNotConfigured>;

/** Runs every lookup at once, as `Promise.all` did, into a Map. */
const mapAll = <K, V>(
  keys: Iterable<K>,
  resolve: (key: K) => Effect.Effect<V, FilesNotConfigured>
) =>
  Effect.forEach(
    keys,
    (key) => Effect.map(resolve(key), (value) => [key, value] as const),
    { concurrency: "unbounded" }
  ).pipe(Effect.map((entries) => new Map(entries)));

/** An object without its `undefined` fields, as the wire format leaves them out. */
export const withoutUndefined = <T extends Record<string, unknown>>(
  value: T
): T =>
  Object.fromEntries(
    Object.entries(value).filter(([, inner]) => inner !== undefined)
  ) as T;

const ratio = (width?: number, height?: number) =>
  width && height && width > 0 && height > 0 ? width / height : undefined;

/** The width over height of the image a card shows: a link's chosen or found image, or its screenshot, or a file's own size. */
export const mediaAspectRatio = (card: CardWithUrls) => {
  if (card.type === "link") {
    const override = card.hasThumbnailOverride
      ? card.thumbnailOverride
      : undefined;
    if (override) {
      return ratio(override.width, override.height);
    }
    const preview = card.metadata?.linkPreview;
    return card.linkPreviewImageUrl
      ? ratio(preview?.imageWidth, preview?.imageHeight)
      : ratio(preview?.screenshotWidth, preview?.screenshotHeight);
  }
  return ratio(card.fileMetadata?.width, card.fileMetadata?.height);
};

/**
 * A card without its image text, which only its detail shows;
 * `hasOcrText` says it has some.
 */
export const omitCardText = <
  T extends { aiOcrText?: string; aiTranscript?: string },
>(
  card: T
): Omit<T, "aiOcrText" | "aiTranscript"> & { hasOcrText?: true } => {
  const { aiOcrText, aiTranscript: _aiTranscript, ...rest } = card;
  return {
    ...rest,
    ...(aiOcrText?.trim() ? { hasOcrText: true as const } : {}),
  };
};

const resolveImageRenditions = (
  env: ReadEnv,
  key: string,
  renditions: readonly FilesImageRendition[]
): Effect.Effect<
  Partial<Record<FilesImageRendition, string>>,
  FilesNotConfigured
> =>
  mapAll(renditions, (rendition) => imageUrl(env, key, rendition)).pipe(
    Effect.map((resolved) =>
      Object.fromEntries(
        [...resolved].filter((entry): entry is [FilesImageRendition, string] =>
          Boolean(entry[1])
        )
      )
    )
  );

interface CardStorageKeys {
  fileKey?: string;
  linkPreviewImageKey?: string;
  linkPreviewMedia?: {
    contentType?: string;
    height?: number;
    posterContentType?: string;
    posterHeight?: number;
    posterKey?: string;
    posterWidth?: number;
    storageKey: string;
    type: "image" | "video";
    width?: number;
  }[];
  screenshotKey?: string;
  scrubKey?: string;
  thumbnailKey?: string;
  thumbnailOverrideKey?: string;
}

/** `attachFileUrls`: every link a card shows, full size unless `gridOnly`. */
export const attachFileUrls = Effect.fn("cards.attachFileUrls")(function* (
  env: ReadEnv,
  cards: CardDoc[],
  options: { gridOnly?: boolean } = {}
) {
  const storageKeys = new Set<string>();
  const gridImageKeys = new Set<string>();
  const keysByCard = new Map<string, CardStorageKeys>();

  for (const card of cards) {
    const keys: CardStorageKeys = {};
    if (card.fileKey) {
      if (!(options.gridOnly && card.type === "image")) {
        storageKeys.add(card.fileKey);
      }
      keys.fileKey = card.fileKey;
    }
    if (card.thumbnailKey) {
      gridImageKeys.add(card.thumbnailKey);
      keys.thumbnailKey = card.thumbnailKey;
    }
    if (card.scrubKey && card.fileMetadata?.scrub) {
      storageKeys.add(card.scrubKey);
      keys.scrubKey = card.scrubKey;
    }
    const preview = card.metadata?.linkPreview;
    if (preview?.imageStorageKey) {
      gridImageKeys.add(preview.imageStorageKey);
      keys.linkPreviewImageKey = preview.imageStorageKey;
    }
    if (card.thumbnailOverride) {
      gridImageKeys.add(card.thumbnailOverride.storageKey);
      keys.thumbnailOverrideKey = card.thumbnailOverride.storageKey;
    }
    const media = (preview?.media ?? []).flatMap((item) => {
      if (!item.storageKey) {
        return [];
      }
      if (item.type === "video") {
        storageKeys.add(item.storageKey);
      }
      if (item.posterStorageKey) {
        gridImageKeys.add(item.posterStorageKey);
      }
      if (item.type === "image") {
        gridImageKeys.add(item.storageKey);
      }
      return [
        {
          type: item.type,
          storageKey: item.storageKey,
          posterKey: item.posterStorageKey,
          contentType: item.contentType,
          width: item.width,
          height: item.height,
          posterContentType: item.posterContentType,
          posterWidth: item.posterWidth,
          posterHeight: item.posterHeight,
        },
      ];
    });
    if (media.length) {
      keys.linkPreviewMedia = media;
    }
    if (preview?.screenshotStorageKey) {
      gridImageKeys.add(preview.screenshotStorageKey);
      keys.screenshotKey = preview.screenshotStorageKey;
    }
    keysByCard.set(card._id, keys);
  }

  const imagesById = new Map(
    cards.flatMap((card) =>
      card.type === "image" && card.fileKey ? [[card._id, card.fileKey]] : []
    )
  );
  const fileNamesByKey = new Map(
    cards.flatMap((card) =>
      card.fileKey
        ? [[card.fileKey, card.fileMetadata?.fileName ?? null] as const]
        : []
    )
  );
  const [urlMap, gridUrlMap, imageRenditions] = yield* Effect.all(
    [
      mapAll(storageKeys, (key) =>
        objectUrl(env, key, fileNamesByKey.get(key))
      ),
      mapAll(gridImageKeys, (key) => imageUrl(env, key, "grid")),
      mapAll(imagesById.keys(), (id) =>
        resolveImageRenditions(
          env,
          imagesById.get(id) as string,
          options.gridOnly
            ? ["compact", "grid"]
            : ["compact", "detail", "tiny", "grid"]
        )
      ),
    ],
    { concurrency: "unbounded" }
  );

  return cards.map((stored) => {
    const { workflowArtifactKeys: _artifacts, ...card } = stored;
    const keys = keysByCard.get(card._id) ?? {};
    const linkPreviewMedia = keys.linkPreviewMedia?.flatMap((item) => {
      const url =
        item.type === "image"
          ? gridUrlMap.get(item.storageKey)
          : urlMap.get(item.storageKey);
      if (!url) {
        return [];
      }
      return [
        withoutUndefined({
          type: item.type,
          url,
          contentType: item.contentType,
          width: item.width,
          height: item.height,
          posterUrl: item.posterKey
            ? (gridUrlMap.get(item.posterKey) ?? undefined)
            : undefined,
          posterContentType: item.posterContentType,
          posterWidth: item.posterWidth,
          posterHeight: item.posterHeight,
        }),
      ];
    });
    const fallbackLinkPreviewImageUrl =
      linkPreviewMedia?.find((item) => item.type === "image")?.url ??
      linkPreviewMedia?.find((item) => item.type === "video")?.posterUrl;
    const imageUrls = imageRenditions.get(card._id);
    const overrideUrl = keys.thumbnailOverrideKey
      ? gridUrlMap.get(keys.thumbnailOverrideKey)
      : undefined;
    const scrapedImageUrl = keys.linkPreviewImageKey
      ? (gridUrlMap.get(keys.linkPreviewImageKey) ?? undefined)
      : fallbackLinkPreviewImageUrl;
    return withoutUndefined({
      ...omitCardText(card),
      fileUrl:
        keys.fileKey && !(options.gridOnly && card.type === "image")
          ? (urlMap.get(keys.fileKey) ?? undefined)
          : undefined,
      detailUrl: imageUrls?.detail ?? undefined,
      thumbnailUrl:
        imageUrls?.grid ??
        (keys.thumbnailKey
          ? (gridUrlMap.get(keys.thumbnailKey) ?? undefined)
          : undefined),
      compactUrl: imageUrls?.compact ?? undefined,
      placeholderUrl: imageUrls?.tiny ?? undefined,
      screenshotUrl: keys.screenshotKey
        ? (gridUrlMap.get(keys.screenshotKey) ?? undefined)
        : undefined,
      scrubUrl: keys.scrubKey
        ? (urlMap.get(keys.scrubKey) ?? undefined)
        : undefined,
      linkPreviewMedia: linkPreviewMedia?.length ? linkPreviewMedia : undefined,
      linkPreviewImageUrl: overrideUrl ?? scrapedImageUrl,
      ...(overrideUrl ? { hasThumbnailOverride: true as const } : {}),
    }) as CardWithUrls;
  });
});

/** `attachGridFileUrls`: grid links, and link metadata without its raw fields. */
export const attachGridFileUrls: AttachCardUrls = (env, cards) =>
  attachFileUrls(
    env,
    cards.map((card) => {
      if (!card.metadata) {
        return card;
      }
      const metadata = { ...card.metadata };
      if (metadata.linkPreview) {
        const { raw: _raw, ...preview } = metadata.linkPreview;
        metadata.linkPreview = preview;
      }
      if (metadata.linkCategory) {
        const { raw: _raw, ...category } = metadata.linkCategory;
        metadata.linkCategory = category;
      }
      return { ...card, metadata };
    }),
    { gridOnly: true }
  );

/** `attachCardSummaryUrls`: the few links a card summary shows. */
export const attachCardSummaryUrls: AttachCardUrls = Effect.fn(
  "cards.attachCardSummaryUrls"
)(function* (env: ReadEnv, cards: CardDoc[]) {
  const thumbnailKeys = new Set<string>();
  const screenshotKeys = new Set<string>();
  const linkImageKeys = new Set<string>();
  for (const card of cards) {
    if (card.thumbnailKey) {
      thumbnailKeys.add(card.thumbnailKey);
    }
    if (card.metadata?.linkPreview?.screenshotStorageKey) {
      screenshotKeys.add(card.metadata.linkPreview.screenshotStorageKey);
    }
    if (card.metadata?.linkPreview?.imageStorageKey) {
      linkImageKeys.add(card.metadata.linkPreview.imageStorageKey);
    }
    if (card.thumbnailOverride) {
      linkImageKeys.add(card.thumbnailOverride.storageKey);
    }
  }
  const gridUrls = (keys: Set<string>) =>
    mapAll(keys, (key) => imageUrl(env, key, "grid"));
  const imageKeys = new Map(
    cards.flatMap((card) =>
      card.type === "image" && card.fileKey ? [[card._id, card.fileKey]] : []
    )
  );
  const [renditionMap, screenshotUrlMap, linkImageUrlMap, imageCardUrls] =
    yield* Effect.all(
      [
        mapAll(thumbnailKeys, (key) =>
          resolveImageRenditions(env, key, ["grid", "compact", "tiny"])
        ),
        gridUrls(screenshotKeys),
        gridUrls(linkImageKeys),
        mapAll(imageKeys.keys(), (id) =>
          resolveImageRenditions(env, imageKeys.get(id) as string, [
            "compact",
            "tiny",
            "grid",
          ])
        ),
      ],
      { concurrency: "unbounded" }
    );
  return cards.map(({ workflowArtifactKeys: _artifacts, ...card }) => {
    const overrideUrl = card.thumbnailOverride
      ? linkImageUrlMap.get(card.thumbnailOverride.storageKey)
      : undefined;
    const thumbnails = card.thumbnailKey
      ? renditionMap.get(card.thumbnailKey)
      : undefined;
    const image = imageCardUrls.get(card._id);
    const screenshotKey = card.metadata?.linkPreview?.screenshotStorageKey;
    const imageKey = card.metadata?.linkPreview?.imageStorageKey;
    return withoutUndefined({
      ...card,
      thumbnailUrl: image?.grid ?? thumbnails?.grid ?? undefined,
      compactUrl: image?.compact ?? thumbnails?.compact ?? undefined,
      placeholderUrl: image?.tiny ?? thumbnails?.tiny ?? undefined,
      screenshotUrl: screenshotKey
        ? (screenshotUrlMap.get(screenshotKey) ?? undefined)
        : undefined,
      linkPreviewImageUrl:
        overrideUrl ??
        (imageKey ? (linkImageUrlMap.get(imageKey) ?? undefined) : undefined),
      ...(overrideUrl ? { hasThumbnailOverride: true as const } : {}),
    }) as CardWithUrls;
  });
});

/** `finishCards`: links signed by `attach`, quote cards without quote marks. */
export const finishedCards = (
  ctx: Pick<ReadContext, "env">,
  cards: CardDoc[],
  attach: AttachCardUrls = attachFileUrls
): Effect.Effect<CardWithUrls[], FilesNotConfigured> =>
  Effect.map(
    attach(ctx.env, cards),
    (signed) =>
      applyQuoteFormattingToList(
        signed as unknown as CardDoc[]
      ) as unknown as CardWithUrls[]
  );

/** `finishedCards` as a Promise. */
export const finishCards = (
  ...args: Parameters<typeof finishedCards>
): Promise<CardWithUrls[]> => Effect.runPromise(finishedCards(...args));

const MAX_TEXT_ROWS_PER_CARD = 33;

/** A card's transcript, its parts joined in order (`readCardTranscript`). */
export const readCardTranscript = (
  ctx: Pick<ReadContext, "vault">,
  card: Pick<CardDoc, "_id" | "aiTranscriptCharCount">
): string | undefined => {
  if (card.aiTranscriptCharCount === undefined) {
    return;
  }
  const rows = documentsFrom<Doc<"cardTextContents">>(
    cardTextContents,
    ctx.vault
      .select()
      .from(cardTextContents)
      .where(eq(cardTextContents.cardId, card._id))
      .orderBy(asc(cardTextContents.creationTime), asc(cardTextContents.id))
      .limit(MAX_TEXT_ROWS_PER_CARD)
      .values()
  )
    .filter((row) => row.kind === "transcript")
    .sort((left, right) => (left.part ?? 0) - (right.part ?? 0));
  return rows.length ? rows.map((row) => row.text).join("") : undefined;
};

/** A ready article's Markdown link and image links, in order. */
const articleUrls = (
  env: ReadEnv,
  card: CardDoc
): Effect.Effect<
  Pick<CardWithUrls, "articleImageUrls" | "articleUrl">,
  FilesNotConfigured
> => {
  if (card.article?.status !== "ready") {
    return Effect.succeed({});
  }
  return Effect.forEach(
    [card.article.textKey, ...card.article.imageKeys],
    (key) => objectUrl(env, key),
    { concurrency: "unbounded" }
  ).pipe(
    Effect.map(([articleUrl, ...imageUrls]) =>
      articleUrl
        ? { articleUrl, articleImageUrls: imageUrls.map((url) => url ?? "") }
        : {}
    )
  );
};

/** `finishCardDetail`: a card's detail, with its full text and article. */
export const finishedCardDetail = Effect.fn("cards.finishedCardDetail")(
  function* (ctx: Pick<ReadContext, "env" | "vault">, card: CardDoc) {
    const [withUrls] = yield* finishedCards(ctx, [card]);
    if (!withUrls) {
      return yield* Effect.die(new Error("A card's detail is missing"));
    }
    const aiTranscript = readCardTranscript(ctx, card);
    const article = yield* articleUrls(ctx.env, card);
    const detail: CardWithUrls = {
      ...withUrls,
      ...article,
      ...(aiTranscript === undefined ? {} : { aiTranscript }),
      ...(card.aiOcrText === undefined ? {} : { aiOcrText: card.aiOcrText }),
    };
    return detail;
  }
);

/** `finishedCardDetail` as a Promise. */
export const finishCardDetail = (
  ...args: Parameters<typeof finishedCardDetail>
): Promise<CardWithUrls> => Effect.runPromise(finishedCardDetail(...args));
