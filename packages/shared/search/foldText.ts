const NON_ASCII = /[^\0-\u007f]/;
// Only on Latin letters, as the backend's index has it. Elsewhere a mark can
// make another letter or sign: й is not и, が is not か, ≠ is not =.
const LATIN_ACCENTS = /(\p{Script=Latin})[\u0300-\u036f]+/gu;
const CURLY_APOSTROPHES = /[\u2018\u2019\u02bc]/g;
// The note editor writes `foo_bar` as `foo\_bar`, as Markdown does. A run of
// backslashes is read once, whatever follows, so a long one stays quick, and
// shrinks to one or none, so folding twice changes nothing.
const BACKSLASH_RUNS = /\\+([^\\]?)/g;
const ESCAPABLE = /^[!-/:-@[\]^_`{-~]$/;

const unescaped = (_run: string, next: string) =>
  ESCAPABLE.test(next) ? next : `\\${next}`;

/**
 * Text as search compares it: lowercase, without accents or Markdown's
 * escapes, and with straight apostrophes, so `creme` finds "Crème" and `it's`
 * finds "it’s". The backend's index ignores them too.
 */
export const foldSearchText = (text: string): string => {
  const lower = text.toLowerCase().replace(BACKSLASH_RUNS, unescaped);
  return NON_ASCII.test(lower)
    ? lower
        .normalize("NFD")
        .replace(LATIN_ACCENTS, "$1")
        .normalize("NFC")
        .replace(CURLY_APOSTROPHES, "'")
    : lower;
};
