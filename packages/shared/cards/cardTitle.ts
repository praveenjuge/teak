import { cutText } from "../text/cutText";
import type { Token, Tokens } from "marked";
import { replaceCardLinkTokens } from "./cardLinks";
import { cardOwnTitle } from "./cardOwnTitle";
import { MAX_CARD_TITLE_LENGTH } from "../constants";
import { decodeEntities, lexMarkdown, plainText } from "../text/markdownTokens";
import { urlHostForDisplay } from "../utils/urlHost";

export { cardOwnTitle } from "./cardOwnTitle";
export { MAX_CARD_TITLE_LENGTH } from "../constants";

const LONE_HIGH_SURROGATE = /[\uD800-\uDBFF]$/;

/**
 * Trims a title and cuts one past `MAX_CARD_TITLE_LENGTH`, never leaving
 * half of a character that takes two UTF-16 units.
 */
export const truncateCardTitle = (value: string): string => {
  const title = value.trim();
  if (title.length <= MAX_CARD_TITLE_LENGTH) {
    return title;
  }
  return cutText(title, MAX_CARD_TITLE_LENGTH)
    .replace(LONE_HIGH_SURROGATE, "")
    .trimEnd();
};

export type ParsedCardTitle =
  { kind: "title"; title: string } | { kind: "clear" } | { kind: "invalid" };

export const parseCardTitle = (value: unknown): ParsedCardTitle => {
  if (value === null) {
    return { kind: "clear" };
  }
  if (typeof value !== "string") {
    return { kind: "invalid" };
  }
  const title = truncateCardTitle(value);
  return title ? { kind: "title", title } : { kind: "clear" };
};

const CONTENT_PREVIEW_LENGTH = 280;
const LINE_BREAK = /\r?\n/;

interface TitledCard {
  aiTranscriptPreview?: string;
  content?: string;
  fileMetadata?: { fileName?: string };
  metadata?: { linkPreview?: { status?: string; title?: string } };
  metadataTitle?: string;
  metadataTitleEdited?: boolean;
  type: string;
  url?: string;
}

export const cardPreviewText = (
  card: TitledCard,
  linkTitle: (title: string, id: string) => string = (title) => title
): string | undefined =>
  cutText(
    (card.type === "audio"
      ? card.aiTranscriptPreview
      : replaceCardLinkTokens(card.content ?? "", linkTitle)
    )?.trim(),
    CONTENT_PREVIEW_LENGTH
  ) || undefined;

const blockText = (token: Token): string => {
  switch (token.type) {
    case "code":
      return token.text;
    case "html":
      return "";
    case "list":
      return (token as Tokens.List).items
        .map((item) => plainText(item.tokens, true))
        .join(" ");
    case "table":
      return (token as Tokens.Table).header
        .map((cell) => plainText(cell.tokens, true))
        .join(" ");
    default: {
      const block = token as Tokens.Generic;
      return block.tokens
        ? plainText([token], true)
        : decodeEntities(block.text ?? "");
    }
  }
};

const lineText = (line: string): string =>
  lexMarkdown(line).map(blockText).join(" ").replace(/\s+/g, " ").trim() ||
  line.trim();

export const cardDisplayTitle = (
  card: TitledCard,
  previewText = cardPreviewText(card)
): string =>
  cardOwnTitle({
    metadataTitle: card.metadataTitle,
    metadataTitleEdited: card.metadataTitleEdited,
    previewTitle:
      card.metadata?.linkPreview?.status === "success"
        ? card.metadata.linkPreview.title
        : undefined,
  }) ||
  card.fileMetadata?.fileName ||
  (card.type === "link" ? urlHostForDisplay(card.url) : undefined) ||
  (previewText ? lineText(previewText.split(LINE_BREAK, 1)[0]) : "") ||
  (card.type === "palette" ? "Color palette" : "Saved card");
