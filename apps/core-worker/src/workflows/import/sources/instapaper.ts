import { Result } from "effect";
import type { ParsedBookmarkItem } from "./bookmarks";
import { readCsvTable } from "./csv";
import {
  folderPath,
  type ImportSourceError,
  linkItem,
  notAnExport,
  parseSourceDate,
} from "./sourceItems";

const SOURCE = "Instapaper";

const parseJsonOrUndefined = (raw: string): unknown =>
  Result.try(() => JSON.parse(raw)).pipe(Result.getOrElse(() => undefined));

function parseTags(raw: string): string[] {
  if (!raw) {
    return [];
  }
  const parsed = parseJsonOrUndefined(raw);
  return Array.isArray(parsed)
    ? parsed.map((tag) => String(tag))
    : raw.split(",");
}

/**
 * Instapaper's CSV export: `URL, Title, Selection, Folder, Timestamp` and,
 * in newer exports, `Tags`. Folder is "Unread", "Archive", "Starred" or a
 * folder of the user's. Selection is the highlighted passage, which becomes
 * the link's highlight.
 */
export const parseInstapaperCsv = (
  csv: string
): Result.Result<ParsedBookmarkItem[], ImportSourceError> =>
  Result.gen(function* () {
    const table = yield* readCsvTable(csv);
    if (!(table.has("url") && table.has("folder"))) {
      return yield* notAnExport(SOURCE);
    }
    return table.rows.map((row) => {
      const folder = table.cell(row, "folder");
      const kind = folder.toLowerCase();
      const isSystem =
        kind === "unread" || kind === "archive" || kind === "starred";
      const name = isSystem ? undefined : folderPath([folder]);
      return linkItem(SOURCE, {
        url: table.cell(row, "url"),
        title: table.cell(row, "title"),
        highlights: [{ quote: table.cell(row, "selection") }],
        tags: parseTags(table.cell(row, "tags")),
        folders: name ? [name] : undefined,
        isArchived: kind === "archive",
        isFavorited: kind === "starred",
        createdAt: parseSourceDate(table.cell(row, "timestamp")),
      });
    });
  });
