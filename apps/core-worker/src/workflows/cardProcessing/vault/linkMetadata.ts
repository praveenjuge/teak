import {
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { Effect } from "effect";
import { type CardPatch, patchCard } from "../../../backend/cards/cardWrites";
import type { Doc } from "../../../backend/documents/model";
import { cards } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";
import { queueObjectDeletion } from "../../../backend/writes/outbox";
import { keyPrefixOf } from "./processingRpc";

// A link's preview, screenshot and preview image (`linkMetadata.ts`). A
// write that swaps a stored object deletes the one it replaced once it
// commits, or the one it brought when it doesn't. The Core Worker archives
// raw payloads itself before it writes.

type CardDoc = Doc<"cards">;
type CardMetadata = NonNullable<CardDoc["metadata"]>;
type StoredLinkPreview = NonNullable<CardMetadata["linkPreview"]>;

const cardOf = (ctx: WriteContext, cardId: string) =>
  ctx.docs.get<CardDoc>(cards, cardId);

export const ownerKeyPrefix = (ctx: WriteContext, userId: string) =>
  filesCardKeyPrefix(parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX), userId);

/**
 * `assertArchivedRawReference`: a raw payload the Core Worker archived
 * must name this card's own key for that kind and digest.
 */
export const assertArchivedRawReference = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: Pick<CardDoc, "id">,
  kind: "linkCategory" | "linkPreview",
  part:
    | { raw?: unknown; rawSha256?: string; rawStorageKey?: string }
    | null
    | undefined
): Effect.fn.Return<void> {
  if (part?.rawStorageKey === undefined || part.raw !== undefined) {
    return;
  }
  const digest = part.rawSha256;
  if (!(digest && /^[a-f0-9]{64}$/.test(digest))) {
    return yield* Effect.die(
      new Error(
        digest
          ? "raw_metadata_invalid_key"
          : "raw_metadata_card_namespace_mismatch"
      )
    );
  }
  if (!/^[a-z0-9]+$/i.test(card.id)) {
    return yield* Effect.die(new Error("raw_metadata_invalid_key"));
  }
  const key = `${ownerKeyPrefix(ctx, ctx.teakUserId)}/${card.id}/raw-${kind}/${digest}.json`;
  if (part.rawStorageKey !== key) {
    return yield* Effect.die(new Error("raw_metadata_card_namespace_mismatch"));
  }
});

export const commitCardStorageSwap = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  patch: CardPatch,
  storage: { introduced: string[]; replaced: string[] }
): Effect.fn.Return<boolean> {
  const committed = yield* patchCard(ctx, cardId, patch);
  yield* queueObjectDeletion(
    ctx,
    committed ? storage.replaced : storage.introduced
  );
  return committed;
});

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

export const updateCardMetadata = Effect.fnUntraced(function* (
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
) {
  const existingCard = yield* cardOf(ctx, cardId);
  if (!existingCard) {
    yield* Effect.logError(`Card ${cardId} not found for metadata update`);
    return;
  }
  const previous = existingCard.metadata?.linkPreview;
  if (refresh && status === "failed" && previous?.status === "success") {
    yield* Effect.logWarning(
      "[linkMetadata] Refresh couldn't read the page; kept the stored preview",
      { cardId, error: linkPreview?.error }
    );
    return yield* patchCard(ctx, cardId, {
      metadataStatus: "completed",
      updatedAt: ctx.now,
    });
  }
  const next = linkPreview ? { ...linkPreview } : undefined;
  yield* assertArchivedRawReference(ctx, existingCard, "linkPreview", next);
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
  return yield* commitCardStorageSwap(ctx, cardId, updateFields, {
    introduced: introducedRefs,
    replaced: replacedRefs,
  });
});

export const updateCardScreenshot = Effect.fnUntraced(function* (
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
) {
  const card = yield* cardOf(ctx, cardId);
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
  const sameScreenshot =
    existingLinkPreview.screenshotStorageKey === screenshotStorageKey;
  const bytes = screenshotBytes ?? (sameScreenshot ? previousBytes : undefined);
  yield* commitCardStorageSwap(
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
});

export const updateCardPreviewImage = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    cardId: string;
    imageHeight: number;
    imageStorageKey: string;
    imageUpdatedAt: number;
    imageUrl: string;
    imageWidth: number;
  }
) {
  const card = yield* cardOf(ctx, args.cardId);
  const preview = card?.metadata?.linkPreview;
  if (
    card?.type !== "link" ||
    preview?.status !== "success" ||
    preview.imageUrl !== args.imageUrl ||
    preview.imageStorageKey
  ) {
    yield* queueObjectDeletion(ctx, args.imageStorageKey);
    return false;
  }
  return yield* commitCardStorageSwap(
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
});

export const getCardForLinkFetch = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardId }: { cardId: string }
) {
  const card = yield* cardOf(ctx, cardId);
  if (!card) {
    return null;
  }
  return {
    type: card.type,
    url: card.url,
    userId: ctx.teakUserId,
    keyPrefix: keyPrefixOf(ctx),
    processingStatus: card.processingStatus?.classify
      ? { classify: { status: card.processingStatus.classify.status } }
      : undefined,
  };
});

export const getCardForScreenshot = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardId }: { cardId: string }
) {
  const card = yield* cardOf(ctx, cardId);
  if (!card) {
    return null;
  }
  const preview = card.metadata?.linkPreview;
  return {
    type: card.type,
    url: card.url,
    userId: ctx.teakUserId,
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
});
