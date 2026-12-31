import { decodeNamedCharacterReference } from "decode-named-character-reference";
import {
  Marked,
  type Token,
  type TokenizerAndRendererExtension,
  type Tokens,
} from "marked";
import { CARD_LINK_PATTERN } from "../cards/cardLinks";

export type { Token, Tokens } from "marked";

/**
 * Teak's one Markdown parse: marked with GFM and footnotes. The backend turns
 * its tokens into what the apps draw and highlights anchor to
 * (`preparedMarkdown.ts`).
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

const marked = new Marked({ gfm: true });
const withFootnotes = new Marked({
  extensions: footnoteExtensions,
  gfm: true,
});

const CARD_LINK_AT_START = new RegExp(`^${CARD_LINK_PATTERN.source}`, "u");

export interface CardLinkToken extends Tokens.Generic {
  cardId: string;
  title: string;
  type: "cardLink";
}

const withCardLinks = new Marked({
  extensions: [
    ...footnoteExtensions,
    {
      level: "inline",
      name: "cardLink",
      start: (src) => src.indexOf("[["),
      tokenizer(src) {
        const match = CARD_LINK_AT_START.exec(src);
        return match
          ? {
              cardId: match[2],
              raw: match[0],
              title: match[1],
              type: "cardLink",
            }
          : undefined;
      },
    },
  ],
  gfm: true,
});

/**
 * The parser calls itself for each quote and list inside another, so a text
 * nested thousands deep runs it out of stack: that is read as plain text.
 */
const lex = (parser: Marked, source: string): Token[] => {
  // eslint-disable-next-line teak/no-promise-code -- marked only throws, and this is called outside Effects.
  try {
    return parser.lexer(source);
  } catch (error) {
    if (!(error instanceof RangeError)) {
      throw error;
    }
    const text = { raw: source, text: source, type: "text" } as const;
    return [{ ...text, tokens: [text], type: "paragraph" }];
  }
};

/** A note's tokens for editing: links to cards are tokens of their own. */
export const lexNote = (source: string): Token[] =>
  source.includes("|teak:") ? lex(withCardLinks, source) : lexMarkdown(source);

// Looking for footnotes searches the rest of the text at every paragraph, so
// a long text without any (1 MB took about 4 s) is spared it.
export const lexMarkdown = (source: string): Token[] =>
  lex(source.includes("[^") ? withFootnotes : marked, source);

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
const ENTITY = /&(#(?:\d{1,7}|x[\da-f]{1,6})|[\da-z]{1,31});/giu;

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

export const isSafeHref = (href: string) =>
  hasScheme(href.trim(), ["http", "https", "mailto"]);
export const isSafeSrc = (src: string) =>
  hasScheme(src.trim(), ["http", "https"]);

// GFM matches a footnote reference to its definition ignoring case and runs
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
