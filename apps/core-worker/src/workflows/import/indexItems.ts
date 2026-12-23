import { MAX_IMPORT_FILE_BYTES } from "@teak/shared/files/limits";
import { checkImportCard } from "@teak/shared/import/validate";
import { urlKey } from "@teak/shared/utils/urlKey";
import { Data, Result } from "effect";

export type ImportIndexItem = ReturnType<typeof normalizeIndexItem>;

/** An archive's card whose file isn't in the ZIP as the card says. */
class ImportFileRefused extends Data.TaggedError("ImportFileRefused")<{
  readonly message: string;
}> {}

const refuseFile = (message: string) =>
  Result.fail(new ImportFileRefused({ message }));

export function normalizeIndexItem(
  raw: unknown,
  sourceIndex: number,
  entries: Map<string, { uncompressedSize: number }>,
  seenUrls: Set<string>
) {
  return Result.gen(function* () {
    const card = yield* checkImportCard(raw);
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
        return yield* refuseFile(`Missing ZIP entry: ${card.file.path}`);
      }
      if (entry.uncompressedSize > MAX_IMPORT_FILE_BYTES) {
        return yield* refuseFile("File exceeds the 20 MiB limit");
      }
      if (
        card.file.fileSize !== undefined &&
        card.file.fileSize !== entry.uncompressedSize
      ) {
        return yield* refuseFile("File size does not match the archive entry");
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
      ...(card.highlights ? { highlights: card.highlights } : {}),
      colors: card.colors,
      importedCreatedAt: card.createdAt,
      ...(card.savedAt !== undefined &&
      card.createdAt !== undefined &&
      card.savedAt > card.createdAt
        ? { importedSavedAt: card.savedAt }
        : {}),
      importedCompletedAt: card.completedAt,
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
        failureReason: error.message,
      };
    })
  );
}
