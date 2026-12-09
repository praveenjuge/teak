/**
 * An article's Markdown as the text Teak's reader shows, with whitespace
 * collapsed. Highlights' offsets point into this text. It walks the same
 * marked tokens the web reader renders (apps/web/src/components/
 * card-previews/MarkdownRenderer.tsx) and puts a line break wherever the
 * renderer does; the reader's tests check both give the same text.
 */

import type { Token, Tokens } from "marked";
import { parseArticleImageToken } from "../article";
import {
  decodeEntities,
  type FootnoteDefToken,
  type FootnoteRefToken,
  footnoteDefinitions,
  footnoteKey,
  lexMarkdown,
  withoutOpeningTitle,
} from "../markdownTokens";
import { normalizeReaderText } from "./anchor";

const NEWLINE = "\n";
// The renderer's footnotes heading and back-reference arrow.
const FOOTNOTES_LABEL = "Footnotes";
const BACK_ARROW = "↩";

interface Context {
  definitions: Map<string, FootnoteDefToken>;
  footnoteOrder: string[];
  imageCount: number;
  referenceCounts: Map<string, number>;
}

const footnoteReference = (token: FootnoteRefToken, context: Context) => {
  const label = footnoteKey(token.label);
  if (!context.definitions.has(label)) {
    return `[^${token.label}]`;
  }
  let index = context.footnoteOrder.indexOf(label);
  if (index < 0) {
    index = context.footnoteOrder.push(label) - 1;
  }
  context.referenceCounts.set(
    label,
    (context.referenceCounts.get(label) ?? 0) + 1
  );
  return String(index + 1);
};

// Only the article's own images show, with their caption.
const imageText = ({ href, title }: Tokens.Image, context: Context) => {
  const index = parseArticleImageToken(href);
  return index !== null && index < context.imageCount ? (title ?? "") : "";
};

const inlineText = (tokens: Token[] | undefined, context: Context): string =>
  (tokens ?? [])
    .map((token) => {
      switch (token.type) {
        case "text":
          return token.tokens
            ? inlineText(token.tokens, context)
            : decodeEntities(token.text);
        case "escape":
        case "codespan":
          return token.text;
        case "strong":
        case "em":
        case "del":
        case "link":
          return inlineText(token.tokens, context);
        case "br":
          return NEWLINE;
        case "image":
          return imageText(token as Tokens.Image, context);
        case "footnoteRef":
          return footnoteReference(token as FootnoteRefToken, context);
        case "html":
          return "";
        default:
          return typeof (token as Tokens.Generic).text === "string"
            ? (token as Tokens.Generic).text
            : "";
      }
    })
    .join("");

const listItemText = (item: Tokens.ListItem, context: Context): string => {
  const children = item.tokens.filter((token) => token.type !== "space");
  let text = "";
  children.forEach((child, index) => {
    const isText = child.type === "text" || child.type === "paragraph";
    if (child.type === "checkbox") {
      text += " ";
      return;
    }
    if (item.loose || !isText || index > 0) {
      text += NEWLINE;
    }
    text +=
      isText && !item.loose
        ? inlineText(child.tokens, context)
        : (blockText(child, context) ?? "");
  });
  const tail = children.at(-1);
  if (
    item.loose ||
    (tail && tail.type !== "text" && tail.type !== "paragraph")
  ) {
    text += NEWLINE;
  }
  return text;
};

// Table cells sit side by side: the page has no whitespace between them.
const tableText = (table: Tokens.Table, context: Context): string =>
  [table.header, ...table.rows]
    .flat()
    .map((cell) => inlineText(cell.tokens, context))
    .join("");

/** A block's text, or null for one the renderer leaves out. */
function blockText(token: Token, context: Context): string | null {
  switch (token.type) {
    case "paragraph":
    case "heading":
      return inlineText(token.tokens, context);
    case "text":
      return inlineText(token.tokens ?? [token], context);
    case "blockquote":
      return blocksText(token.tokens ?? [], context, true);
    case "list":
      return (token as Tokens.List).items
        .map((item) => NEWLINE + listItemText(item, context))
        .join("")
        .concat(NEWLINE);
    case "table":
      return tableText(token as Tokens.Table, context);
    case "code":
      return `${(token as Tokens.Code).text}\n`;
    case "hr":
      return "";
    case "space":
    case "def":
    case "html":
    case "footnoteDef":
      return null;
    default:
      return typeof (token as Tokens.Generic).text === "string"
        ? (token as Tokens.Generic).text
        : null;
  }
}

function blocksText(tokens: Token[], context: Context, around = false) {
  const parts: string[] = [];
  for (const token of tokens) {
    const text = blockText(token, context);
    if (text === null) {
      continue;
    }
    if (around || parts.length > 0) {
      parts.push(NEWLINE);
    }
    parts.push(text);
  }
  if (around && parts.length > 0) {
    parts.push(NEWLINE);
  }
  return parts.join("");
}

const backReferences = (label: string, context: Context) => {
  const count = context.referenceCounts.get(label) ?? 1;
  let text = "";
  for (let reference = 1; reference <= count; reference++) {
    text += reference > 1 ? ` ${BACK_ARROW}${reference}` : BACK_ARROW;
  }
  return text;
};

const footnotesText = (context: Context): string => {
  let items = "";
  // Rendering a note can reference another, which grows the order.
  // biome-ignore lint/style/useForOf: the order grows while it is walked
  for (let index = 0; index < context.footnoteOrder.length; index++) {
    const label = context.footnoteOrder[index];
    const tokens = (context.definitions.get(label)?.tokens ?? []).filter(
      (token) => token.type !== "space"
    );
    const tail = tokens.at(-1);
    const body = tokens.map((token) =>
      token === tail && token.type === "paragraph"
        ? `${inlineText(token.tokens, context)} ${backReferences(label, context)}`
        : (blockText(token, context) ?? "")
    );
    if (tail?.type !== "paragraph") {
      body.push(backReferences(label, context));
    }
    items += `${NEWLINE}${NEWLINE}${body.map((text) => text + NEWLINE).join("")}`;
  }
  return `${FOOTNOTES_LABEL}${NEWLINE}${items}${NEWLINE}`;
};

export const markdownToReaderText = (
  markdown: string,
  { imageCount = 0, title }: { imageCount?: number; title?: string } = {}
): string => {
  const tokens = lexMarkdown(markdown);
  const context: Context = {
    definitions: footnoteDefinitions(tokens),
    footnoteOrder: [],
    imageCount,
    referenceCounts: new Map(),
  };
  const content = blocksText(withoutOpeningTitle(tokens, title), context);
  const footnotes =
    context.footnoteOrder.length > 0
      ? `${content ? NEWLINE : ""}${footnotesText(context)}`
      : "";
  return normalizeReaderText(content + footnotes);
};
