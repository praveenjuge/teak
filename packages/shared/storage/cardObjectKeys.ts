type OptionalKey = string | undefined;

/**
 * The card fields that name R2 objects the card owns, as the orphan sweep
 * reads them.
 */
export interface CardStorageKeys {
  article?: { status: string; textKey?: OptionalKey; imageKeys?: string[] };
  documentTextKey?: OptionalKey;
  fileKey?: OptionalKey;
  metadata?: {
    linkCategory?: { rawStorageKey?: OptionalKey };
    linkPreview?: {
      rawStorageKey?: OptionalKey;
      imageStorageKey?: OptionalKey;
      media?: { posterStorageKey?: OptionalKey; storageKey?: OptionalKey }[];
      screenshotStorageKey?: OptionalKey;
    };
  };
  pageArchive?: { storageKey: string };
  pendingPageSnapshotKey?: OptionalKey;
  previewKey?: OptionalKey;
  previousThumbnailOverride?: { override: { storageKey: string } | null };
  scrubKey?: OptionalKey;
  thumbnailKey?: OptionalKey;
  thumbnailOverride?: { storageKey: string };
  workflowArtifactKeys?: string[];
}

export const cardStorageObjectKeys = (card: CardStorageKeys): string[] => {
  const linkPreview = card.metadata?.linkPreview;
  return [
    card.fileKey,
    card.thumbnailKey,
    card.scrubKey,
    card.previewKey,
    card.documentTextKey,
    ...(card.workflowArtifactKeys ?? []),
    linkPreview?.rawStorageKey,
    card.metadata?.linkCategory?.rawStorageKey,
    linkPreview?.imageStorageKey,
    linkPreview?.screenshotStorageKey,
    ...(linkPreview?.media ?? []).flatMap((item) => [
      item.storageKey,
      item.posterStorageKey,
    ]),
    card.thumbnailOverride?.storageKey,
    card.previousThumbnailOverride?.override?.storageKey,
    card.pageArchive?.storageKey,
    card.pendingPageSnapshotKey,
    card.article?.textKey,
    ...(card.article?.imageKeys ?? []),
  ].filter((key, index, keys): key is string =>
    Boolean(key && keys.indexOf(key) === index)
  );
};
