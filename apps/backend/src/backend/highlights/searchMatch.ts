export interface HighlightSearchMatch {
  field: "note" | "quote";
  highlightId: string;
  /** The matched word's place in `text`, as UTF-16 offsets. */
  matchEnd: number;
  matchStart: number;
  text: string;
}

export const HIGHLIGHT_EXCERPT_CHARS = 160;
const LEAD_CHARS = 20;
const ELLIPSIS = "…";
const WORD = /[\p{Alphabetic}\p{N}]+/gu;

const fold = (char: string) =>
  char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export const highlightSearchTerms = (query: string): string[] =>
  [...query.matchAll(WORD)].map(([word]) => [...word].map(fold).join(""));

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
