// The last part of a word like "t-shirts" counts too.
const PLURAL = /(?:^|-)\p{Script=Latin}{3,}s$/u;
// "glass", "bus" and "analysis" end in an s of their own.
const NOT_PLURAL = /(?:ss|us|is)$/;
// Words that end in s in the singular, or mean something else without it:
// "canvas" isn't about Canva.
const OWN_WORDS = new Set([
  "always",
  "atlas",
  "bias",
  "canvas",
  "chaos",
  "christmas",
  "does",
  "ethos",
  "goods",
  "https",
  "james",
  "lens",
  "mars",
  "news",
  "ours",
  "overseas",
  "perhaps",
  "texas",
  "theirs",
  "whereas",
  "yours",
]);
const MIN_SINGULAR = 3;
const WORD_CHARACTER = /[\p{L}\p{N}\p{M}]/u;

const lastPart = (word: string) => word.slice(word.lastIndexOf("-") + 1);

/**
 * What a plural search word may be in the singular: "bananas" gives "banana",
 * "boxes" gives "boxe" and "box", "stories" gives "storie" and "story", and
 * "analyses" gives "analyse", "analys" and "analysis". A guess that is no word
 * finds nothing. `word` is lowercase.
 */
export const singularForms = (word: string): string[] => {
  if (
    !PLURAL.test(word) ||
    NOT_PLURAL.test(word) ||
    OWN_WORDS.has(lastPart(word))
  ) {
    return [];
  }
  const forms = [word.slice(0, -1)];
  if (word.length > 4 && word.endsWith("ies")) {
    forms.push(`${word.slice(0, -3)}y`);
  } else if (/(?:ch|sh|[osxz])es$/.test(word)) {
    forms.push(word.slice(0, -2));
    if (word.endsWith("ses")) {
      forms.push(`${word.slice(0, -2)}is`);
    }
  }
  // "uses" isn't about "us", nor "theses" about "these".
  return forms.filter(
    (form) => lastPart(form).length >= MIN_SINGULAR && form !== "these"
  );
};

const holdsWholeWord = (text: string, word: string): boolean => {
  for (
    let at = text.indexOf(word);
    at !== -1;
    at = text.indexOf(word, at + 1)
  ) {
    const before = text.charAt(at - 1);
    const after = text.charAt(at + word.length);
    if (!(WORD_CHARACTER.test(before) || WORD_CHARACTER.test(after))) {
      return true;
    }
  }
  return false;
};

/**
 * Whether `text` holds each of `words`, or the singular of a plural one as a
 * word of its own: "cats" finds "cat", not "category". Both are folded with
 * `foldSearchText`.
 */
export const holdsSearchWords = (
  text: string,
  words: readonly string[]
): boolean =>
  words.every(
    (word) =>
      text.includes(word) ||
      singularForms(word).some((form) => holdsWholeWord(text, form))
  );
