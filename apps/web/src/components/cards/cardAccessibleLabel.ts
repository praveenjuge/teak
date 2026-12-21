import type { TeakTranslator } from "@teak/i18n";
import { cardTitle } from "../../lib/cardTypes";
import type { LinkTitleTranslator } from "../../lib/linkTitle";
import type { CardWithUrls } from "./types";

/**
 * The longest title a tile's name keeps whole. A tile shows about this much
 * text (a note's few lines, a quote's four), and voice control finds a tile
 * by the words on it, so a title that fits is never cut.
 */
export const MAX_ACCESSIBLE_TITLE_LENGTH = 160;
// A cut steps back to the last space after this share of the limit, so a
// screen reader never reads half a word; text without spaces (Chinese,
// Japanese) is cut at the limit instead.
const MIN_WORD_CUT_SHARE = 0.6;
const TRAILING_BREAK = /[\s,.;:!?\-–—]+$/u;

/**
 * Shortens a long title for a tile's accessible name at a word boundary,
 * with an ellipsis. Counts characters, not UTF-16 units, so an emoji is never
 * split.
 */
export const clipAccessibleTitle = (
  title: string,
  max: number = MAX_ACCESSIBLE_TITLE_LENGTH
): string => {
  const characters = Array.from(title);
  if (characters.length <= max) {
    return title;
  }
  const kept = characters.slice(0, max - 1);
  const head = kept.join("");
  const space = head.search(/\s\S*$/u);
  // Measured in characters, like the limit, so emoji before the space
  // don't make an early space look late enough.
  const spaceAt = space < 0 ? -1 : Array.from(head.slice(0, space)).length;
  const words =
    spaceAt >= Math.floor(max * MIN_WORD_CUT_SHARE)
      ? head.slice(0, space)
      : head;
  return `${words.replace(TRAILING_BREAK, "") || words}…`;
};

export function getCardAccessibleLabel(
  card: Pick<
    CardWithUrls,
    | "content"
    | "fileName"
    | "linkPreviewStatus"
    | "linkPreviewTitle"
    | "metadataTitle"
    | "metadataTitleEdited"
    | "type"
    | "url"
  >,
  t: TeakTranslator<"cards.accessibleLabel">,
  linkTitle: LinkTitleTranslator
): string {
  const type = card.type || "card";
  const title = cardTitle(card, linkTitle);
  if (!title) {
    return t("untitled", { type });
  }
  return t("titled", { title: clipAccessibleTitle(title), type });
}
