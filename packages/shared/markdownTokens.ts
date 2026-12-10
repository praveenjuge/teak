import { decodeNamedCharacterReference } from "decode-named-character-reference";
import {
  Marked,
  type Token,
  type TokenizerAndRendererExtension,
  type Tokens,
} from "marked";

/**
 * Teak's one Markdown parse: marked with GFM and footnotes. The web app
 * renders its tokens (apps/web/src/components/card-previews/
 * MarkdownRenderer.tsx), and the reader's text, which highlights anchor to,
 * is read from the same tokens (highlights/readerText.ts).
 */

export interface FootnoteRefToken extends Tokens.Generic {
  label: string;
  type: "footnoteRef";
}

export interface FootnoteDefToken extends Tokens.Generic {
  label: string;
  tokens: Tokens.Generic[];
  type: "footnoteDef";
}

// GFM footnotes, which marked leaves out. A definition may be indented up
// to three spaces, as GFM allows.
const DEFINITION =
  /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*([^\n]*(?:\n(?:[ \t]*\n)*(?:[ \t]{4}|\t)[^\n]*)*)(?:\n|$)/u;
const REFERENCE = /^\[\^([^\]\s]+)\]/u;
const CONTINUATION_INDENT = /\n(?:[ \t]{4}|\t)/gu;

const footnoteExtensions: TokenizerAndRendererExtension[] = [
  {
    level: "block",
    name: "footnoteDef",
    start: (src) => src.match(/^ {0,3}\[\^[^\]\s]+\]:/mu)?.index,
    tokenizer(src) {
      const match = DEFINITION.exec(src);
      if (!match) {
        return;
      }
      const body = match[2].replace(CONTINUATION_INDENT, "\n").trim();
      return {
        label: match[1],
        raw: match[0],
        tokens: this.lexer.blockTokens(body, []),
        type: "footnoteDef",
      };
    },
  },
  {
    level: "inline",
    name: "footnoteRef",
    start: (src) => src.indexOf("[^"),
    tokenizer(src) {
      const match = REFERENCE.exec(src);
      return match
        ? { label: match[1], raw: match[0], type: "footnoteRef" }
        : undefined;
    },
  },
];

const marked = new Marked({ extensions: footnoteExtensions, gfm: true });

/** The Markdown's block tokens. */
export const lexMarkdown = (source: string): Token[] => marked.lexer(source);

/** A numeric character reference, with CommonMark's invalid code points. */
const decodeNumeric = (value: string, base: number): string => {
  const code = Number.parseInt(value, base);
  const masked = code % 65_536;
  if (
    code < 9 ||
    code === 11 ||
    (code > 13 && code < 32) ||
    (code > 126 && code < 160) ||
    (code > 55_295 && code < 57_344) ||
    (code > 64_975 && code < 65_008) ||
    masked === 65_535 ||
    masked === 65_534 ||
    code > 1_114_111
  ) {
    return "�";
  }
  return String.fromCodePoint(code);
};

// The character references CommonMark decodes: every HTML5 named entity
// and decimal or hex references.
const ENTITY = /&(#(?:\d{1,7}|x[\da-f]{1,6})|[\da-z]{1,31});/giu;

/** A text token's text with its character references decoded. */
export const decodeEntities = (text: string): string =>
  text.replace(ENTITY, (match, reference: string) => {
    if (reference.startsWith("#")) {
      const hex = reference[1] === "x" || reference[1] === "X";
      return decodeNumeric(reference.slice(hex ? 2 : 1), hex ? 16 : 10);
    }
    return decodeNamedCharacterReference(reference) || match;
  });

const SCHEME = /^([^/?#:]*):/u;

const hasScheme = (url: string, allowed: readonly string[]): boolean => {
  const scheme = SCHEME.exec(url)?.[1];
  return scheme === undefined || allowed.includes(scheme.toLowerCase());
};

/** A link kept as a link: http, https, mailto or a relative address. */
export const isSafeHref = (href: string) =>
  hasScheme(href.trim(), ["http", "https", "mailto"]);
/** An image shown: http, https or a relative address. */
export const isSafeSrc = (src: string) =>
  hasScheme(src.trim(), ["http", "https"]);

// GFM matches a footnote reference to its definition ignoring case and runs
// of whitespace.
export const footnoteKey = (label: string) =>
  label
    .replace(/[\t\n\r ]+/gu, " ")
    .trim()
    .toLowerCase()
    .toUpperCase();

/**
 * Every footnote definition, by key. Definitions count wherever they are,
 * inside a quote or a list too, as GFM has them; the first of a label wins.
 */
export const footnoteDefinitions = (
  tokens: readonly Token[],
  definitions = new Map<string, FootnoteDefToken>()
): Map<string, FootnoteDefToken> => {
  for (const token of tokens) {
    if (token.type === "footnoteDef") {
      const key = footnoteKey(token.label);
      if (!definitions.has(key)) {
        definitions.set(key, token as FootnoteDefToken);
      }
    }
    const nested = token as Tokens.Generic;
    if (Array.isArray(nested.tokens)) {
      footnoteDefinitions(nested.tokens, definitions);
    }
    if (Array.isArray(nested.items)) {
      footnoteDefinitions(nested.items, definitions);
    }
  }
  return definitions;
};

/**
 * Inline tokens' text, without raw HTML or footnote marks. Images drop out
 * unless `imageAlt` keeps their alt text, as card previews do.
 */
export const plainText = (
  tokens: Token[] | undefined,
  imageAlt = false
): string =>
  (tokens ?? [])
    .map((token) => {
      switch (token.type) {
        case "text":
          return token.tokens
            ? plainText(token.tokens, imageAlt)
            : decodeEntities(token.text);
        case "codespan":
        case "escape":
          return token.text;
        case "br":
          return "\n";
        case "image":
          return imageAlt ? decodeEntities(token.text) : "";
        case "html":
        case "footnoteRef":
          return "";
        default:
          return plainText((token as Tokens.Generic).tokens, imageAlt);
      }
    })
    .join("");

const normalizeTitle = (text: string) =>
  text.replace(/\s+/gu, " ").trim().toLocaleLowerCase();

/**
 * The blocks to show: without an opening heading that repeats `title`,
 * which the page shows already.
 */
export const withoutOpeningTitle = (
  tokens: Token[],
  title: string | undefined
): Token[] => {
  const opening = tokens.find(
    (token) =>
      token.type !== "space" &&
      token.type !== "def" &&
      token.type !== "html" &&
      token.type !== "footnoteDef"
  );
  return title &&
    opening?.type === "heading" &&
    // A heading compared with the card's title, not a secret.
    // nosemgrep
    normalizeTitle(plainText(opening.tokens)) === normalizeTitle(title)
    ? tokens.filter((token) => token !== opening)
    : tokens;
};
