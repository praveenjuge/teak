import type { ImportMode } from "@teak/convex/shared/importSources";
import { type ParsedBookmarkItem, parseBookmarksHtml } from "./bookmarks";
import { parseGenericCsv } from "./genericCsv";
import { parseInstapaperCsv } from "./instapaper";
import { parseLinksText } from "./links";
import { parseLinkwardenJson } from "./linkwarden";
import { parseMymindCsv } from "./mymind";
import { parseOmnivoreJson } from "./omnivore";
import { parsePocketExport } from "./pocket";
import { parseRaindropCsv } from "./raindrop";
import { parseReadwiseCsv } from "./readwise";

export type TextImportMode = Exclude<ImportMode, "archive">;

export function parseImportSource(
  mode: TextImportMode,
  text: string
): ParsedBookmarkItem[] {
  switch (mode) {
    case "bookmarks":
      return parseBookmarksHtml(text);
    case "pocket":
      return parsePocketExport(text);
    case "raindrop":
      return parseRaindropCsv(text);
    case "instapaper":
      return parseInstapaperCsv(text);
    case "readwise":
      return parseReadwiseCsv(text);
    case "omnivore":
      return parseOmnivoreJson(text);
    case "linkwarden":
      return parseLinkwardenJson(text);
    case "mymind":
      return parseMymindCsv(text);
    case "csv":
      return parseGenericCsv(text);
    case "links":
      return parseLinksText(text);
    default:
      throw new Error(`Unsupported import source: ${mode satisfies never}`);
  }
}
