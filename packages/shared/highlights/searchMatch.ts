/**
 * Which of a card's highlights a keyword search matched, as a short excerpt
 * the card shows in search results. Words match as keyword search does:
 * whole words, the last one as a prefix, ignoring case and accents.
 */

export interface HighlightSearchMatch {
  /** Where the excerpt comes from: the highlighted passage or its note. */
  field: "note" | "quote";
  highlightId: string;
  /** The matched word's place in `text`, as UTF-16 offsets. */
  matchEnd: number;
  matchStart: number;
  /** The passage or note around the match, with "…" where it was cut. */
  text: string;
}

/** How many characters an excerpt keeps around its match. */
export const HIGHLIGHT_EXCERPT_CHARS = 160;
/**
 * How many characters an excerpt keeps before its match, so the word stays in
 * the two lines a phone's narrow tile shows.
 */
const LEAD_CHARS = 20;
const ELLIPSIS = "…";
const WORD = /[\p{Alphabetic}\p{N}]+/gu;

/** One character folded the way the search index folds it. */
const fold = (char: string) =>
  char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The search's words, folded, the last kept as a prefix. */
export const highlightSearchTerms = (query: string): string[] =>
  [...query.matchAll(WORD)].map(([word]) => [...word].map(fold).join(""));

/** The first word of `text` a term matches, as offsets into `text`. */
const firstMatch = (
  text: string,
  terms: readonly string[]
): { end: number; start: number } | null => {
  const last = terms.length - 1;
  for (const found of text.matchAll(WORD)) {
    const word = [...found[0]].map(fold).join("");
    const hit = terms.some((term, index) =>
      index === last ? word.startsWith(term) : word === term
    );
    if (hit) {
      return { end: found.index + found[0].length, start: found.index };
    }
  }
  return null;
};

/**
 * `text` cut at word breaks to about `HIGHLIGHT_EXCERPT_CHARS`, starting about
 * `LEAD_CHARS` before its match.
 */
const excerpt = (
  text: string,
  match: { end: number; start: number }
): Pick<HighlightSearchMatch, "matchEnd" | "matchStart" | "text"> => {
  const clean = text.replace(/\s+/g, " ");
  // Collapsing spaces only shortens runs, so map the match through it.
  const shift = (offset: number) =>
    text.slice(0, offset).replace(/\s+/g, " ").length;
  const start = shift(match.start);
  const end = shift(match.end);
  let from = Math.max(0, start - LEAD_CHARS);
  if (from > 0) {
    const space = clean.indexOf(" ", from);
    from = space >= 0 && space < start ? space + 1 : from;
  }
  let to = Math.min(clean.length, from + HIGHLIGHT_EXCERPT_CHARS);
  if (to < clean.length) {
    const space = clean.lastIndexOf(" ", to);
    to = space > end ? space : Math.max(to, end);
  }
  const head = from > 0 ? ELLIPSIS : "";
  const tail = to < clean.length ? ELLIPSIS : "";
  return {
    matchEnd: end - from + head.length,
    matchStart: start - from + head.length,
    text: `${head}${clean.slice(from, to).trim()}${tail}`,
  };
};

/**
 * The first highlight, in reading order, whose passage or note holds a word
 * of `query`; a passage beats a note. Null when none does.
 */
export const findHighlightMatch = (
  highlights: readonly { id: string; note?: string | null; quote: string }[],
  query: string
): HighlightSearchMatch | null => {
  const terms = highlightSearchTerms(query);
  if (terms.length === 0) {
    return null;
  }
  for (const field of ["quote", "note"] as const) {
    for (const highlight of highlights) {
      const text = highlight[field];
      const match = text ? firstMatch(text, terms) : null;
      if (text && match) {
        return { field, highlightId: highlight.id, ...excerpt(text, match) };
      }
    }
  }
  return null;
};
