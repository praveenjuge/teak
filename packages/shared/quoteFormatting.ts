const OPENING_QUOTE_TO_CLOSING = new Map<string, string>([
  ['"', '"'],
  ["'", "'"],
  ["`", "`"],
  ["＂", "＂"],
  ["“", "”"],
  ["„", "“"],
  ["‘", "’"],
  ["‚", "‘"],
  ["❝", "❞"],
  ["❛", "❜"],
  ["«", "»"],
  ["‹", "›"],
  ["｢", "｣"],
  ["「", "」"],
  ["『", "』"],
  ["《", "》"],
  ["〈", "〉"],
  ["〝", "〞"],
  ["﹁", "﹂"],
  ["﹃", "﹄"],
]);

const SYMMETRIC_QUOTES = new Set(['"', "'", "`", "＂"]);

const TRAILING_ATTRIBUTION_PREFIX = new Set(["—", "-", "–", "―", "~"]);
const TRAILING_PAREN_PREFIX = new Set(["(", "[", "{"]);
const TRAILING_PUNCT_ONLY = /^[\s.,!?;:…·、。！？；：•]+$/u;

export interface QuoteNormalizationResult {
  removedQuotes: boolean;
  text: string;
}

const getClosingChar = (char: string): string | undefined => {
  if (OPENING_QUOTE_TO_CLOSING.has(char)) {
    return OPENING_QUOTE_TO_CLOSING.get(char);
  }

  if (SYMMETRIC_QUOTES.has(char)) {
    return char;
  }

  return undefined;
};

const isAllowedTrailingText = (text: string): boolean => {
  if (!text) {
    return true;
  }

  if (!text.trim()) {
    return true;
  }

  const trimmed = text.trimStart();
  if (!trimmed) {
    return true;
  }

  const first = trimmed[0];
  if (
    TRAILING_ATTRIBUTION_PREFIX.has(first) ||
    TRAILING_PAREN_PREFIX.has(first)
  ) {
    return true;
  }

  if (TRAILING_PUNCT_ONLY.test(trimmed)) {
    return true;
  }

  return false;
};

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const SPACE_CHAR = /\s/;

/**
 * Whether `inner` closes the quote and opens another, as in `"Yes" and "No"`,
 * so the outer marks belong to two quotes. Balanced quotes inside, as in
 * `"He called it "fast" and "safe"."`, are nested. A quote between letters,
 * as in "it's", or escaped with a backslash is not a quote mark.
 */
const closesAndReopens = (
  inner: string,
  opening: string,
  closing: string
): boolean => {
  let depth = 0;
  let closed = false;
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i];
    const previous = inner[i - 1];
    const next = inner[i + 1];
    if (previous === "\\" || (char !== opening && char !== closing)) {
      continue;
    }
    const opens =
      opening === closing
        ? !(previous && WORD_CHAR.test(previous)) &&
          next !== undefined &&
          !SPACE_CHAR.test(next)
        : char === opening;
    const closes =
      opening === closing
        ? previous !== undefined &&
          !SPACE_CHAR.test(previous) &&
          !(next && WORD_CHAR.test(next))
        : char === closing;
    if (closes && depth > 0) {
      depth--;
    } else if (opens) {
      if (closed) {
        return true;
      }
      depth++;
    } else if (closes) {
      closed = true;
    }
  }
  return false;
};

const findClosingIndex = (
  value: string,
  opening: string,
  closing: string
): number => {
  for (let i = value.length - 1; i > 0; i--) {
    if (value[i] !== closing) {
      continue;
    }

    const trailing = value.slice(i + 1);
    if (
      isAllowedTrailingText(trailing) &&
      !closesAndReopens(value.slice(1, i), opening, closing)
    ) {
      return i;
    }
  }

  return -1;
};

// A Markdown blockquote marker: up to three spaces, `>`, and one optional
// space or tab (CommonMark). Four spaces start a code block instead.
const BLOCKQUOTE_MARKER = /^ {0,3}>[ \t]?/;

/**
 * Drops the `>` markers of text that is wholly a Markdown blockquote, as
 * `> a` or `> a\n>\n> b`, one level at a time. Text with any non-blank line
 * outside the blockquote keeps its markers.
 */
const stripBlockquoteMarkers = (value: string): string => {
  let working = value;
  while (true) {
    const lines = working.split("\n");
    const quoted = lines.filter((line) => line.trim());
    if (
      quoted.length === 0 ||
      !quoted.every((line) => BLOCKQUOTE_MARKER.test(line))
    ) {
      return working;
    }
    working = lines
      .map((line) => line.replace(BLOCKQUOTE_MARKER, ""))
      .join("\n")
      .trim();
  }
};

/**
 * Quote text without its wrapping: a Markdown blockquote's `>` markers, then
 * the quote marks around it. `removedQuotes` says whether quote marks were
 * removed; `text` is the content unchanged when there was nothing to remove.
 */
export const normalizeQuoteContent = (
  content?: string | null
): QuoteNormalizationResult => {
  const original = typeof content === "string" ? content : "";
  const unquoted = stripBlockquoteMarkers(original).trim();
  const strippedBlockquote = unquoted !== original.trim();
  let working = unquoted;

  if (working.length < 2) {
    return {
      text: strippedBlockquote ? working : original,
      removedQuotes: false,
    };
  }

  let removed = false;

  while (working.length > 1) {
    const first = working[0];
    const closing = getClosingChar(first);
    if (!closing) {
      break;
    }

    const closingIndex = findClosingIndex(working, first, closing);
    if (closingIndex === -1) {
      break;
    }

    const before = working.slice(1, closingIndex);
    const after = working.slice(closingIndex + 1);
    working = `${before}${after}`.trim();
    removed = true;
  }

  return {
    text: removed || strippedBlockquote ? working : original,
    removedQuotes: removed,
  };
};

/** The fields of a card quote formatting reads. */
interface QuotableCard {
  content?: string;
  type: string;
}

export const applyQuoteDisplayFormatting = <T extends QuotableCard>(
  card: T
): T => {
  const normalization = normalizeQuoteContent(card.content ?? "");
  const shouldFormat = card.type === "quote" || normalization.removedQuotes;

  if (!shouldFormat || normalization.text === card.content) {
    return card;
  }

  return { ...card, content: normalization.text } as T;
};

export const applyQuoteFormattingToList = <T extends QuotableCard>(
  cards: T[]
): T[] => cards.map(applyQuoteDisplayFormatting);
