import type { Doc } from "@teak/convex/_generated/dataModel";
import { filesCardKeyPrefix, parseFilesKeyPrefix } from "@teak/files-protocol";
import { z } from "zod";
import { convexId } from "../../reads/appApi";
import { cards } from "../../vault/schema";
import { type CardPatch, patchCard } from "../../writes/cards/cardWrites";
import type { WriteContext } from "../../writes/context";
import { queueObjectDeletion } from "../../writes/outbox";
import { type GatewayFunctions, gateway } from "../gateway";
import { keyPrefixOf } from "./processingRpc";

// A link's preview, screenshot and preview image (`linkMetadata.ts`). A
// write that swaps a stored object deletes the one it replaced once it
// commits, or the one it brought when it doesn't. Convex also schedules
// `rawMetadataMaintenance.archiveCard` when a raw payload is still inline;
// the Core Worker archives raw payloads itself before it writes, so that
// fallback isn't ported.

type CardDoc = Doc<"cards">;
type CardMetadata = NonNullable<CardDoc["metadata"]>;
type StoredLinkPreview = NonNullable<CardMetadata["linkPreview"]>;

const cardOf = (ctx: WriteContext, cardId: string) =>
  ctx.docs.get<CardDoc>(cards, cardId);

/** `buildR2UserPrefix`: where a card owner's objects live. */
export const ownerKeyPrefix = (ctx: WriteContext, userId: string) =>
  filesCardKeyPrefix(parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX), userId);

/**
 * `assertArchivedRawReference`: a raw payload the Core Worker archived
 * must name this card's own key for that kind and digest.
 */
export const assertArchivedRawReference = (
  ctx: WriteContext,
  card: Pick<CardDoc, "_id" | "userId">,
  kind: "linkCategory" | "linkPreview",
  part:
    | { raw?: unknown; rawSha256?: string; rawStorageKey?: string }
    | null
    | undefined
): void => {
  if (part?.rawStorageKey === undefined || part.raw !== undefined) {
    return;
  }
  const digest = part.rawSha256;
  if (!(digest && /^[a-f0-9]{64}$/.test(digest))) {
    throw new Error(
      digest
        ? "raw_metadata_invalid_key"
        : "raw_metadata_card_namespace_mismatch"
    );
  }
  if (!/^[a-z0-9]+$/i.test(card._id)) {
    throw new Error("raw_metadata_invalid_key");
  }
  const key = `${ownerKeyPrefix(ctx, card.userId)}/${card._id}/raw-${kind}/${digest}.json`;
  if (part.rawStorageKey !== key) {
    throw new Error("raw_metadata_card_namespace_mismatch");
  }
};

/** `commitCardStorageSwap`. */
export const commitCardStorageSwap = (
  ctx: WriteContext,
  cardId: string,
  patch: CardPatch,
  storage: { introduced: string[]; replaced: string[] }
): boolean => {
  const committed = patchCard(ctx, cardId, patch);
  queueObjectDeletion(ctx, committed ? storage.replaced : storage.introduced);
  return committed;
};

const collectMediaStorageRefs = (
  mediaItems: StoredLinkPreview["media"] | undefined
) => {
  const storageKeys = new Set<string>();
  for (const item of mediaItems ?? []) {
    if (item.storageKey) {
      storageKeys.add(item.storageKey);
    }
    if (item.posterStorageKey) {
      storageKeys.add(item.posterStorageKey);
    }
  }
  return storageKeys;
};

/**
 * Keeps the stored image, screenshot and media a new preview doesn't
 * bring, and lists the ones it replaces.
 */
const carryStoredObjects = (
  previous: StoredLinkPreview | undefined,
  next: StoredLinkPreview | undefined
): string[] => {
  const replaced: string[] = [];
  const previousImage = previous?.imageStorageKey;
  if (previous && previousImage) {
    if (next?.imageStorageKey && next.imageStorageKey !== previousImage) {
      replaced.push(previousImage);
    } else if (next) {
      if (!next.imageStorageKey) {
        next.imageStorageKey = previous.imageStorageKey;
        next.imageUpdatedAt = next.imageUpdatedAt ?? previous.imageUpdatedAt;
      }
      if (next.imageStorageKey === previousImage) {
        next.imageWidth = next.imageWidth ?? previous.imageWidth;
        next.imageHeight = next.imageHeight ?? previous.imageHeight;
      }
    }
  }
  const previousShot = previous?.screenshotStorageKey;
  if (previous && previousShot) {
    if (
      next?.screenshotStorageKey &&
      next.screenshotStorageKey !== previousShot
    ) {
      replaced.push(previousShot);
    } else if (next && !next.screenshotStorageKey) {
      next.screenshotStorageKey = previous.screenshotStorageKey;
      next.screenshotUpdatedAt =
        next.screenshotUpdatedAt ?? previous.screenshotUpdatedAt;
    }
    if (next?.screenshotStorageKey === previousShot) {
      next.screenshotWidth = next.screenshotWidth ?? previous.screenshotWidth;
      next.screenshotHeight =
        next.screenshotHeight ?? previous.screenshotHeight;
      next.screenshotBytes = next.screenshotBytes ?? previous.screenshotBytes;
    }
  }
  if (previous?.media?.length) {
    if (next?.media) {
      const kept = collectMediaStorageRefs(next.media);
      for (const ref of collectMediaStorageRefs(previous.media)) {
        if (!kept.has(ref)) {
          replaced.push(ref);
        }
      }
    } else if (next) {
      next.media = previous.media;
    }
  }
  return replaced;
};

/** `updateCardMetadataHandler`. */
const updateCardMetadata = (
  ctx: WriteContext,
  {
    cardId,
    linkPreview,
    refresh,
    status,
  }: {
    cardId: string;
    linkPreview?: StoredLinkPreview;
    refresh?: boolean;
    status: "completed" | "failed";
  }
) => {
  const existingCard = cardOf(ctx, cardId);
  if (!existingCard) {
    console.error(`Card ${cardId} not found for metadata update`);
    return;
  }
  const previous = existingCard.metadata?.linkPreview;
  if (refresh && status === "failed" && previous?.status === "success") {
    console.warn(
      "[linkMetadata] Refresh couldn't read the page; kept the stored preview",
      { cardId, error: linkPreview?.error }
    );
    return patchCard(ctx, cardId, {
      metadataStatus: "completed",
      updatedAt: ctx.now,
    });
  }
  const next = linkPreview ? { ...linkPreview } : undefined;
  assertArchivedRawReference(ctx, existingCard, "linkPreview", next);
  const replacedRefs = carryStoredObjects(previous, next);

  const existingCategory = existingCard.metadata?.linkCategory;
  const updatedMetadata: CardMetadata =
    existingCard.type === "link"
      ? {
          ...(next ? { linkPreview: next } : {}),
          ...(existingCategory ? { linkCategory: existingCategory } : {}),
        }
      : {
          ...existingCard.metadata,
          ...(next === undefined ? {} : { linkPreview: next }),
          ...(existingCategory ? { linkCategory: existingCategory } : {}),
        };
  const updateFields: CardPatch = {
    metadata: updatedMetadata,
    metadataStatus: status,
    updatedAt: ctx.now,
  };
  if (next?.title && !existingCard.metadataTitleEdited) {
    updateFields.metadataTitle = next.title;
  }
  if (next?.description) {
    updateFields.metadataDescription = next.description;
  }

  // A replaced raw archive is never deleted (kept for recovery), but one this
  // write introduces and fails to commit has nothing pointing at it.
  const previousRefs = new Set<string>(
    [
      previous?.imageStorageKey,
      previous?.screenshotStorageKey,
      previous?.rawStorageKey,
      ...collectMediaStorageRefs(previous?.media),
    ].filter((ref): ref is string => Boolean(ref))
  );
  const introducedRefs = [
    next?.imageStorageKey,
    next?.screenshotStorageKey,
    next?.rawStorageKey,
    ...collectMediaStorageRefs(next?.media),
  ].filter(
    (ref): ref is string =>
      ref !== undefined && ref !== "" && !previousRefs.has(ref)
  );
  return commitCardStorageSwap(ctx, cardId, updateFields, {
    introduced: introducedRefs,
    replaced: replacedRefs,
  });
};

/** `updateCardScreenshotHandler`. */
const updateCardScreenshot = (
  ctx: WriteContext,
  {
    cardId,
    screenshotBytes,
    screenshotHeight,
    screenshotStorageKey,
    screenshotUpdatedAt,
    screenshotWidth,
  }: {
    cardId: string;
    screenshotBytes?: number;
    screenshotHeight?: number;
    screenshotStorageKey: string;
    screenshotUpdatedAt: number;
    screenshotWidth?: number;
  }
) => {
  const card = cardOf(ctx, cardId);
  if (card?.type !== "link") {
    return null;
  }
  const existingMetadata = card.metadata || {};
  const existingLinkPreview: StoredLinkPreview =
    existingMetadata.linkPreview || ({} as StoredLinkPreview);
  const previousScreenshotKey =
    existingLinkPreview.screenshotStorageKey &&
    existingLinkPreview.screenshotStorageKey !== screenshotStorageKey
      ? existingLinkPreview.screenshotStorageKey
      : undefined;
  const { screenshotBytes: previousBytes, ...keptLinkPreview } =
    existingLinkPreview;
  // A new screenshot's size says nothing about the old one's, so the old
  // size goes unless the same file is being recorded again.
  const sameScreenshot =
    existingLinkPreview.screenshotStorageKey === screenshotStorageKey;
  const bytes = screenshotBytes ?? (sameScreenshot ? previousBytes : undefined);
  commitCardStorageSwap(
    ctx,
    cardId,
    {
      metadata: {
        ...existingMetadata,
        linkPreview: {
          ...keptLinkPreview,
          screenshotStorageKey,
          screenshotUpdatedAt,
          ...(typeof screenshotWidth === "number" ? { screenshotWidth } : {}),
          ...(typeof screenshotHeight === "number" ? { screenshotHeight } : {}),
          ...(typeof bytes === "number" ? { screenshotBytes: bytes } : {}),
        },
      },
      updatedAt: ctx.now,
    },
    {
      introduced: sameScreenshot ? [] : [screenshotStorageKey],
      replaced: previousScreenshotKey ? [previousScreenshotKey] : [],
    }
  );
  return null;
};

/** `updateCardPreviewImageHandler`. */
const updateCardPreviewImage = (
  ctx: WriteContext,
  args: {
    cardId: string;
    imageHeight: number;
    imageStorageKey: string;
    imageUpdatedAt: number;
    imageUrl: string;
    imageWidth: number;
  }
) => {
  const card = cardOf(ctx, args.cardId);
  const preview = card?.metadata?.linkPreview;
  if (
    card?.type !== "link" ||
    preview?.status !== "success" ||
    preview.imageUrl !== args.imageUrl ||
    preview.imageStorageKey
  ) {
    queueObjectDeletion(ctx, args.imageStorageKey);
    return false;
  }
  return commitCardStorageSwap(
    ctx,
    args.cardId,
    {
      metadata: {
        ...card.metadata,
        linkPreview: {
          ...preview,
          imageHeight: args.imageHeight,
          imageStorageKey: args.imageStorageKey,
          imageUpdatedAt: args.imageUpdatedAt,
          imageWidth: args.imageWidth,
        },
      },
      updatedAt: ctx.now,
    },
    { introduced: [args.imageStorageKey], replaced: [] }
  );
};

const cardIdArgs = z.strictObject({ cardId: convexId() });

export const LINK_METADATA_GATEWAY: GatewayFunctions = {
  "linkMetadata:getCardForLinkFetch": gateway.query(
    cardIdArgs,
    (ctx, { cardId }) => {
      const card = cardOf(ctx, cardId);
      if (!card) {
        return null;
      }
      return {
        type: card.type,
        url: card.url,
        userId: card.userId,
        keyPrefix: keyPrefixOf(ctx),
        processingStatus: card.processingStatus?.classify
          ? { classify: { status: card.processingStatus.classify.status } }
          : undefined,
      };
    }
  ),

  "linkMetadata:getCardForScreenshot": gateway.query(
    cardIdArgs,
    (ctx, { cardId }) => {
      const card = cardOf(ctx, cardId);
      if (!card) {
        return null;
      }
      const preview = card.metadata?.linkPreview;
      return {
        type: card.type,
        url: card.url,
        userId: card.userId,
        // A text-only copy has no styles left to show; the page is better.
        ...(card.pageArchive?.kind === "full"
          ? { archiveKey: card.pageArchive.storageKey }
          : {}),
        metadata: preview
          ? {
              linkPreview: {
                status: preview.status,
                screenshotStorageKey: preview.screenshotStorageKey,
              },
            }
          : undefined,
      };
    }
  ),

  "linkMetadata:updateCardMetadata": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      linkPreview: z.any().optional(),
      status: z.enum(["completed", "failed"]),
      refresh: z.boolean().optional(),
    }),
    (ctx, args) =>
      updateCardMetadata(ctx, {
        ...args,
        linkPreview: args.linkPreview as StoredLinkPreview | undefined,
      }),
    { guarded: true }
  ),

  "linkMetadata:updateCardScreenshot": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      screenshotStorageKey: z.string(),
      screenshotUpdatedAt: z.number(),
      screenshotWidth: z.number().optional(),
      screenshotHeight: z.number().optional(),
      screenshotBytes: z.number().optional(),
    }),
    updateCardScreenshot,
    { guarded: true }
  ),

  "linkMetadata:updateCardPreviewImage": gateway.mutation(
    z.strictObject({
      cardId: convexId(),
      imageHeight: z.number(),
      imageStorageKey: z.string(),
      imageUpdatedAt: z.number(),
      imageUrl: z.string(),
      imageWidth: z.number(),
    }),
    updateCardPreviewImage,
    { guarded: true }
  ),
};
