import { MAX_IMPORT_CARDS } from "@teak/shared/files/limits";
import { Result } from "effect";
import { Parser } from "htmlparser2";
import type { ParsedBookmarkItem } from "./bookmarks";
import { readCsvTable } from "./csv";
import {
  IMPORT_LIMIT_TEXT,
  type ImportLimitExceeded,
  type ImportSourceError,
  linkItem,
  notAnExport,
  overLimit,
  parseSourceDate,
} from "./sourceItems";

const SOURCE = "Pocket";

const parsePocketCsv = (
  csv: string
): Result.Result<ParsedBookmarkItem[], ImportSourceError> =>
  Result.gen(function* () {
    const table = yield* readCsvTable(csv);
    if (!(table.has("url") && table.has("time_added"))) {
      return yield* notAnExport(SOURCE);
    }
    return table.rows.map((row) =>
      linkItem(SOURCE, {
        url: table.cell(row, "url"),
        title: table.cell(row, "title"),
        tags: table.cell(row, "tags").split("|"),
        createdAt: parseSourceDate(table.cell(row, "time_added")),
        isArchived: table.cell(row, "status").toLowerCase() === "archive",
      })
    );
  });

function parsePocketHtml(
  html: string
): Result.Result<ParsedBookmarkItem[], ImportSourceError> {
  const output: ParsedBookmarkItem[] = [];
  let heading: string[] | undefined;
  let archived = false;
  let sawSection = false;
  let refused: Result.Result<never, ImportLimitExceeded> | undefined;
  let anchor:
    | { attributes: Record<string, string | undefined>; text: string[] }
    | undefined;
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        if (name === "h1") {
          heading = [];
        }
        if (name === "a") {
          anchor = { attributes, text: [] };
        }
      },
      ontext(text) {
        heading?.push(text);
        anchor?.text.push(text);
      },
      onclosetag(name) {
        if (name === "h1" && heading) {
          const title = heading.join("").trim().toLowerCase();
          archived = title.includes("archive");
          sawSection ||= title === "unread" || title.includes("archive");
          heading = undefined;
        }
        if (name === "a" && anchor) {
          if (output.length >= MAX_IMPORT_CARDS) {
            refused = overLimit(
              `Pocket export exceeds ${IMPORT_LIMIT_TEXT} items`
            );
            parser.pause();
            return;
          }
          output.push(
            linkItem(SOURCE, {
              url: anchor.attributes.href ?? "",
              title: anchor.text.join(""),
              tags: (anchor.attributes.tags ?? "").split(","),
              createdAt: parseSourceDate(anchor.attributes.time_added),
              isArchived: archived,
            })
          );
          anchor = undefined;
        }
      },
    },
    { decodeEntities: true }
  );
  parser.end(html);
  if (refused) {
    return refused;
  }
  return sawSection ? Result.succeed(output) : notAnExport(SOURCE);
}

export function parsePocketExport(
  text: string
): Result.Result<ParsedBookmarkItem[], ImportSourceError> {
  return text.trimStart().startsWith("<")
    ? parsePocketHtml(text)
    : parsePocketCsv(text);
}
