import { MAX_IMPORT_CARDS } from "@teak/shared/files/limits";
import { Result } from "effect";
import type { ParsedBookmarkItem } from "./bookmarks";
import { readCsvTable } from "./csv";
import {
  IMPORT_LIMIT_TEXT,
  type ImportSourceError,
  linkItem,
  notAnExport,
  overLimit,
  parseSourceDate,
} from "./sourceItems";

const SOURCE = "Readwise Reader";
const MAX_ROWS = 100_000;

/**
 * Reader writes Document tags as a Python-style list, `['design', "it's"]`.
 * Reads every quoted string, either quote style, with backslash escapes.
 */
export function parseReaderTags(raw: string): string[] {
  const tags: string[] = [];
  for (const match of raw.matchAll(
    /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g
  )) {
    tags.push((match[1] ?? match[2] ?? "").replace(/\\(.)/g, "$1"));
  }
  return tags;
}

/**
 * Readwise Reader's library CSV: `Title, URL, ID, Document tags, Saved date,
 * Reading progress, Location, Seen`. Feed items are RSS that Reader added on
 * its own; "shortlist" is Reader's Shortlist workflow.
 */
export const parseReadwiseCsv = (
  csv: string
): Result.Result<ParsedBookmarkItem[], ImportSourceError> =>
  Result.gen(function* () {
    const table = yield* readCsvTable(csv, { maxRows: MAX_ROWS });
    if (!(table.has("url") && table.has("location"))) {
      return yield* notAnExport(SOURCE);
    }
    const output: ParsedBookmarkItem[] = [];
    for (const row of table.rows) {
      const location = table.cell(row, "location").toLowerCase();
      if (location === "feed") {
        continue;
      }
      if (output.length === MAX_IMPORT_CARDS) {
        return yield* overLimit(
          `Readwise Reader export exceeds ${IMPORT_LIMIT_TEXT} items`
        );
      }
      const tags = parseReaderTags(table.cell(row, "document tags"));
      output.push(
        linkItem(SOURCE, {
          url: table.cell(row, "url"),
          title: table.cell(row, "title"),
          tags,
          createdAt: parseSourceDate(table.cell(row, "saved date")),
          isArchived: location === "archive",
          isFavorited:
            location === "shortlist" ||
            tags.some((tag) => tag.trim().toLowerCase() === "shortlist"),
        })
      );
    }
    return output;
  });
