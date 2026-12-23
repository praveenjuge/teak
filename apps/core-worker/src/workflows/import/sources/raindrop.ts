import { parseImportedTimestamp } from "@teak/shared/import/validate";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Result } from "effect";
import type { ParsedBookmarkItem } from "./bookmarks";
import { isEmptyRow, parseCsvRows } from "./csv";
import { parseRaindropHighlights } from "./highlightText";
import {
  cleanHighlights,
  cleanTags,
  folderPath,
  type ImportSourceError,
  invalidSource,
} from "./sourceItems";

function parseRaindropCreated(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return;
  }
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds > 0
      ? parseImportedTimestamp(seconds * 1000)
      : undefined;
  }
  return parseImportedTimestamp(trimmed);
}

function isTruthyFavorite(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  return value === "true" || value === "1" || value === "yes";
}

/**
 * Raindrop.io's CSV export: the full export (`id, title, note, excerpt, url,
 * folder, tags, created, cover, highlights, favorite`) or its
 * import-compatible subset. The `highlights` column becomes highlights.
 */
export const parseRaindropCsv = (
  csv: string
): Result.Result<ParsedBookmarkItem[], ImportSourceError> =>
  Result.gen(function* () {
    const normalized = csv.charCodeAt(0) === 0xfe_ff ? csv.slice(1) : csv;
    const rows = yield* parseCsvRows(normalized);
    if (rows.length === 0) {
      return yield* invalidSource("Raindrop CSV is empty");
    }

    const header = rows[0];
    const columns = new Map<string, number>();
    header.forEach((name, index) => {
      const key = name.trim().toLowerCase();
      if (key && !columns.has(key)) {
        columns.set(key, index);
      }
    });
    if (!columns.has("url")) {
      return yield* invalidSource("Raindrop CSV is missing a url column");
    }

    const cell = (row: string[], column: string): string => {
      const index = columns.get(column);
      if (index === undefined) {
        return "";
      }
      return (row[index] ?? "").trim();
    };

    const output: ParsedBookmarkItem[] = [];
    for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];
      if (isEmptyRow(row)) {
        continue;
      }
      const rawUrl = cell(row, "url");
      const url = sanitizeExternalUrl(rawUrl);
      const title = cell(row, "title");
      if (!url) {
        output.push({
          label: title || rawUrl || "Raindrop bookmark",
          error:
            "Raindrop bookmark URL is unsafe: only http and https links can be imported",
        });
        continue;
      }
      const tags = cleanTags(cell(row, "tags").split(","));
      // Raindrop nests collections as "Parent/Child"; one Teak folder each.
      const folder = folderPath(cell(row, "folder").split("/"));
      const notes = cell(row, "note");
      const highlights = cleanHighlights(
        parseRaindropHighlights(cell(row, "highlights"))
      );
      output.push({
        label: title || url,
        card: {
          type: "link",
          content: title || url,
          url,
          tags,
          folders: folder ? [folder] : undefined,
          notes: notes || undefined,
          highlights,
          isFavorited: isTruthyFavorite(cell(row, "favorite")) || undefined,
          createdAt: parseRaindropCreated(cell(row, "created")),
        },
      });
    }
    return output;
  });
