import {
  markdownToPlainText,
  startsWithTable,
} from "../text/markdownPlainText";

/**
 * A card's words as its grid tile shows them, in plain text: `title` (the
 * first line, for its name and screen-reader label), `heading` and `body`
 * (a note's first line and the rest; any other card's whole text in
 * `body`). The backend sends it with grid pages so the web app can draw
 * tiles without its Markdown parser; the app works it out itself for a card
 * that came without it.
 */
export interface CardTileText {
  body?: string;
  heading?: string;
  title?: string;
}

const MAX_NOTE_PREVIEW_SOURCE = 4000;

/** A note's first line as its heading and the rest as its body. */
export function splitNotePreview(content?: string | null): {
  body: string;
  heading?: string;
} {
  const source = (content ?? "").slice(0, MAX_NOTE_PREVIEW_SOURCE).trim();
  const breakAt = source.search(/\n\s*\n|\n/);
  if (breakAt === -1 || startsWithTable(source)) {
    return { body: source };
  }
  const heading = source.slice(0, breakAt).trim();
  const body = source.slice(breakAt).trim();
  return body ? { heading, body } : { body: heading };
}

/** The plain-text name a card without a title of its own goes by. */
export const contentTitle = (content?: string | null): string =>
  markdownToPlainText(content?.trim().split("\n", 1)[0]).trim();

const WORD_TILE_TYPES = new Set(["text", "quote", "palette"]);

/**
 * The tile text for a card whose tile shows its words (notes, quotes, a
 * palette without colours); undefined for every other card.
 */
export const cardTileText = (card: {
  content?: string | null;
  type?: string;
}): CardTileText | undefined => {
  if (!(card.type && WORD_TILE_TYPES.has(card.type) && card.content)) {
    return;
  }
  const tile: CardTileText = {};
  const title = contentTitle(card.content);
  if (title) {
    tile.title = title;
  }
  if (card.type === "text") {
    const { heading, body } = splitNotePreview(card.content);
    const headingText = markdownToPlainText(heading);
    if (headingText) {
      tile.heading = headingText;
    }
    const bodyText = markdownToPlainText(body);
    if (bodyText) {
      tile.body = bodyText;
    }
  } else {
    const bodyText = markdownToPlainText(card.content);
    if (bodyText) {
      tile.body = bodyText;
    }
  }
  return tile;
};
