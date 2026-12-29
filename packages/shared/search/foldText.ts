const NON_ASCII = /[^\0-\u007f]/;
// Accents on Latin, Greek and Cyrillic letters. Other scripts' marks change
// the letter (が is not か), so they stay.
const ACCENTS = /[\u0300-\u036f]/g;
const CURLY_APOSTROPHES = /[\u2018\u2019\u02bc]/g;
// The note editor writes `foo_bar` as `foo\_bar`, as Markdown does.
const MARKDOWN_ESCAPES = /\\([!-/:-@[-`{-~])/g;

/**
 * Text as search compares it: lowercase, without accents or
 * Markdown's escapes, and with straight apostrophes, so `creme` finds "Crème"
 * and `it's` finds "it’s". The backend's index ignores them too.
 */
export const foldSearchText = (text: string): string => {
  const lower = text.toLowerCase().replace(MARKDOWN_ESCAPES, "$1");
  return NON_ASCII.test(lower)
    ? lower
        .normalize("NFD")
        .replace(ACCENTS, "")
        .normalize("NFC")
        .replace(CURLY_APOSTROPHES, "'")
    : lower;
};
