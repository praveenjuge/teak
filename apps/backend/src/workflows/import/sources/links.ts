import { MAX_IMPORT_CARDS } from "@teak/shared/files/limits";
import { Result } from "effect";
import type { ParsedBookmarkItem } from "./bookmarks";
import {
  IMPORT_LIMIT_TEXT,
  type ImportSourceError,
  linkItem,
  notAnExport,
  overLimit,
  withScheme,
} from "./sourceItems";

const MAX_LINE_LABEL = 200;

/**
 * A text file of links: one `URL` or `URL | Title` line per link, as
 * OneTab's "Export URLs" writes them, with blank lines between groups. The URL
 * may leave out `https://`. A line
 * that isn't a link goes to the report with its line number; a file with no
 * links at all is not an export.
 */
export function parseLinksText(
  text: string
): Result.Result<ParsedBookmarkItem[], ImportSourceError> {
  const source = "Text file";
  const output: ParsedBookmarkItem[] = [];
  let links = 0;
  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) {
      continue;
    }
    if (output.length >= MAX_IMPORT_CARDS) {
      return overLimit(`${source} exceeds ${IMPORT_LIMIT_TEXT} links`);
    }
    const separator = line.indexOf(" | ");
    const url = withScheme(
      (separator === -1 ? line : line.slice(0, separator)).trim()
    );
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
      output.push({
        label: Array.from(line).slice(0, MAX_LINE_LABEL).join(""),
        error: `Line ${index + 1} isn't a link`,
      });
      continue;
    }
    links += 1;
    output.push(
      linkItem(source, {
        url,
        title: separator === -1 ? "" : line.slice(separator + 3),
      })
    );
  }
  return links === 0 ? notAnExport(source) : Result.succeed(output);
}
