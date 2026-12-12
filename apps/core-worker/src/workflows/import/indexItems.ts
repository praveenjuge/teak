import { MAX_IMPORT_FILE_BYTES } from "@teak/shared/files/limits";
import { validateImportCard } from "@teak/shared/import/validate";
import { urlKey } from "@teak/shared/utils/urlKey";
import { Result } from "effect";

export type ImportIndexItem = ReturnType<typeof normalizeIndexItem>;

export function normalizeIndexItem(
  raw: unknown,
  sourceIndex: number,
  entries: Map<string, { uncompressedSize: number }>,
  seenUrls: Set<string>
) {
  return Result.try(() => {
    const card = validateImportCard(raw);
    // Two addresses for one page (`www.`, tracking parameters) count once.
    const seenKey = card.url ? (urlKey(card.url) ?? card.url) : undefined;
    if (seenKey && seenUrls.has(seenKey)) {
      return {
        sourceIndex,
        status: "skipped" as const,
        type: card.type,
        content: card.content,
        url: card.url,
        failureCode: "SOURCE_DUPLICATE",
        failureReason: "Duplicate URL in import file",
      };
    }
    if (card.file) {
      const entry = entries.get(card.file.path);
      if (!entry) {
        throw new Error(`Missing ZIP entry: ${card.file.path}`);
      }
      if (entry.uncompressedSize > MAX_IMPORT_FILE_BYTES) {
        throw new Error("File exceeds the 20 MiB limit");
      }
      if (
        card.file.fileSize !== undefined &&
        card.file.fileSize !== entry.uncompressedSize
      ) {
        throw new Error("File size does not match the archive entry");
      }
    }
    if (seenKey) {
      seenUrls.add(seenKey);
    }
    return {
      sourceIndex,
      status: "pending" as const,
      type: card.type,
      content: card.content,
      url: card.url,
      tags: card.tags,
      notes: card.notes,
      isFavorited: card.isFavorited,
      isArchived: card.isArchived,
      metadataTitle: card.metadataTitle,
      folders: card.folders,
      // Only a link with highlights carries them.
      ...(card.highlights ? { highlights: card.highlights } : {}),
      colors: card.colors,
      importedCreatedAt: card.createdAt,
      // Only a card saved again carries it; no archive made before re-saves
      // existed has one.
      ...(card.savedAt !== undefined &&
      card.createdAt !== undefined &&
      card.savedAt > card.createdAt
        ? { importedSavedAt: card.savedAt }
        : {}),
      importedCompletedAt: card.completedAt,
      // Only a pinned card carries it.
      ...(card.pinPosition === undefined
        ? {}
        : { importedPinPosition: card.pinPosition }),
      filePath: card.file?.path,
      fileName: card.file?.fileName,
      fileSize: card.file
        ? entries.get(card.file.path)?.uncompressedSize
        : undefined,
      mimeType: card.file?.mimeType,
      duration: card.file?.duration,
      width: card.file?.width,
      height: card.file?.height,
    };
  }).pipe(
    Result.getOrElse((error) => {
      const value = raw as Record<string, unknown> | null;
      return {
        sourceIndex,
        status: "failed" as const,
        type: "text" as const,
        content:
          typeof value?.content === "string"
            ? value.content.slice(0, 100_000)
            : `Item ${sourceIndex + 1}`,
        failureCode: "INVALID_ITEM",
        failureReason:
          error instanceof Error ? error.message : "Invalid import item",
      };
    })
  );
}
