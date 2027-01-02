import { cutText } from "@teak/shared/text/cutText";
import { Result } from "effect";
import type { ParsedBookmarkItem } from "./bookmarks";
import { readCsvTable } from "./csv";
import {
  cleanTags,
  type ImportSourceError,
  linkItem,
  notAnExport,
  parseSourceDate,
} from "./sourceItems";

const SOURCE = "mymind";
const MAX_NOTES_LENGTH = 100_000;

export const parseMymindCsv = (
  csv: string
): Result.Result<ParsedBookmarkItem[], ImportSourceError> =>
  Result.gen(function* () {
    const table = yield* readCsvTable(csv);
    if (!(table.has("url") && table.has("content") && table.has("tags"))) {
      return yield* notAnExport(SOURCE);
    }
    return table.rows.map((row): ParsedBookmarkItem => {
      const url = table.cell(row, "url");
      const title = table.cell(row, "title");
      const text = table.cell(row, "content");
      const tags = table.cell(row, "tags").split(",");
      const notes = table.cell(row, "note");
      const createdAt = parseSourceDate(table.cell(row, "created"));
      if (url) {
        return linkItem(SOURCE, { url, title, tags, notes, createdAt });
      }
      if (!text) {
        return {
          label: title || `${SOURCE} item`,
          error: `${SOURCE} item has no link or text`,
        };
      }
      return {
        label: title || text.slice(0, 80),
        card: {
          type: "text",
          content: title ? `# ${title}\n\n${text}` : text,
          tags: cleanTags(tags),
          notes: cutText(notes, MAX_NOTES_LENGTH) || undefined,
          createdAt,
        },
      };
    });
  });
