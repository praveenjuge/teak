import { parseSearchQuery } from "@teak/shared/search/qualifiers";
import { Effect, Option } from "effect";
import type { ReadContext } from "../reads/context";
import { vaultRows } from "../vault/vaultSql";
import { searchDocuments, searchTextContents, TERM_SEPARATOR } from "./fts";

// "Did you mean": a search whose words no card holds, with each unknown word
// swapped for the closest one in the person's own library. The words come
// from the titles, text, tags and folder names of cards that aren't hidden
// or in Trash, so a suggestion never gives a hidden card away.

const MIN_WORD_LENGTH = 3;
const MAX_WORD_LENGTH = 40;
/** The most words of one search that are looked up. */
const MAX_CORRECTED_WORDS = 6;
const MAX_VOCABULARY_WORDS = 40_000;
const MAX_VOCABULARY_CARDS = 5000;

const WORD_SPLIT = /[^\p{L}\p{N}'-]+/u;
const WORD_EDGES = /^[-']+|[-']+$/g;
const ONLY_DIGITS = /^\d+$/;

export interface VocabularyWord {
  /** A bit for each letter the word has: two words a few edits apart share most. */
  readonly letters: number;
  weight: number;
}
export type SearchVocabulary = ReadonlyMap<string, VocabularyWord>;

const lettersOf = (word: string) => {
  let letters = 0;
  for (let index = 0; index < word.length; index += 1) {
    // biome-ignore lint/suspicious/noBitwiseOperators: a set of letters in one number
    letters |= 1 << (word.charCodeAt(index) % 32);
  }
  return letters;
};

const bitCount = (value: number) => {
  let bits = value;
  let count = 0;
  while (bits !== 0) {
    // biome-ignore lint/suspicious/noBitwiseOperators: drops the lowest bit
    bits &= bits - 1;
    count += 1;
  }
  return count;
};

export const buildSearchVocabulary = (
  texts: Iterable<string | null | undefined>
): SearchVocabulary => {
  const words = new Map<string, VocabularyWord>();
  for (const text of texts) {
    if (!text) {
      continue;
    }
    for (const raw of text.toLowerCase().split(WORD_SPLIT)) {
      const word = raw.replace(WORD_EDGES, "");
      if (
        word.length < MIN_WORD_LENGTH ||
        word.length > MAX_WORD_LENGTH ||
        ONLY_DIGITS.test(word)
      ) {
        continue;
      }
      const known = words.get(word);
      if (known) {
        known.weight += 1;
      } else if (words.size < MAX_VOCABULARY_WORDS) {
        words.set(word, { letters: lettersOf(word), weight: 1 });
      }
    }
  }
  return words;
};

const allowedEdits = (length: number) => (length <= 4 ? 1 : 2);

/**
 * Edit distance with adjacent swaps (`kestral` → `kestrel` is one), or
 * `limit + 1` as soon as it must exceed `limit`.
 */
export const typoDistance = (left: string, right: string, limit: number) => {
  if (Math.abs(left.length - right.length) > limit) {
    return limit + 1;
  }
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: right.length + 1 }, (_, col) => col);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    let best = row;
    for (let col = 1; col <= right.length; col += 1) {
      const cost = left[row - 1] === right[col - 1] ? 0 : 1;
      let value = Math.min(
        (previous[col] as number) + 1,
        (current[col - 1] as number) + 1,
        (previous[col - 1] as number) + cost
      );
      if (
        row > 1 &&
        col > 1 &&
        left[row - 1] === right[col - 2] &&
        left[row - 2] === right[col - 1]
      ) {
        value = Math.min(value, (beforePrevious[col - 2] as number) + 1);
      }
      current[col] = value;
      best = Math.min(best, value);
    }
    if (best > limit) {
      return limit + 1;
    }
    beforePrevious = previous;
    previous = current;
  }
  return previous[right.length] as number;
};

const closestWord = (
  word: string,
  vocabulary: SearchVocabulary
): Option.Option<string> => {
  const limit = allowedEdits(word.length);
  const letters = lettersOf(word);
  let best: { distance: number; weight: number; word: string } | null = null;
  for (const [candidate, { letters: theirs, weight }] of vocabulary) {
    // One edit changes at most two letters of the set.
    if (
      Math.abs(candidate.length - word.length) > limit ||
      // biome-ignore lint/suspicious/noBitwiseOperators: comparing letter sets
      bitCount(letters ^ theirs) > limit * 2
    ) {
      continue;
    }
    const distance = typoDistance(word, candidate, limit);
    if (
      distance <= limit &&
      (!best ||
        distance < best.distance ||
        (distance === best.distance && weight > best.weight))
    ) {
      best = { distance, weight, word: candidate };
    }
  }
  return Option.fromNullishOr(best?.word);
};

/** `search` with each of `unknown`'s words swapped for the closest known one. */
export const respell = (
  search: string,
  unknown: readonly string[],
  vocabulary: SearchVocabulary
): Option.Option<string> => {
  const replacements = new Map<string, string>();
  for (const term of unknown) {
    const word = term.toLowerCase();
    const closest = closestWord(word, vocabulary);
    if (Option.isSome(closest) && closest.value !== word) {
      replacements.set(term, closest.value);
    }
  }
  return replacements.size === 0
    ? Option.none()
    : Option.some(
        search
          .split(/(\s+)/)
          .map((part) => replacements.get(part) ?? part)
          .join("")
      );
};

const libraryVocabulary = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">
) {
  const { sql } = ctx.vault;
  // A link's `content` is its address, and the JSON around tags is only
  // punctuation, which splits words.
  const cards = yield* vaultRows<{ text: string | null }>(
    sql<{
      text: string | null;
    }>`SELECT coalesce(metadata_title, '') || ' ' || CASE WHEN type = 'link' THEN '' ELSE substr(content, 1, 400) END || ' ' || coalesce(substr(notes, 1, 200), '') || ' ' || coalesce(substr(ai_summary, 1, 300), '') || ' ' || coalesce(tags, '') || ' ' || coalesce(ai_tags, '') AS text FROM cards WHERE is_deleted IS NULL AND is_hidden IS NULL ORDER BY saved_at DESC LIMIT ${MAX_VOCABULARY_CARDS}`
  );
  const folders = yield* vaultRows<{ text: string | null }>(
    sql<{
      text: string | null;
    }>`SELECT name AS text FROM folders WHERE deleting_at IS NULL`
  );
  return buildSearchVocabulary([...folders, ...cards].map(({ text }) => text));
});

/** Whether the search index has every part of `word`, or a word it starts. */
const isKnown = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  userId: string,
  word: string
) {
  for (const part of word.split(TERM_SEPARATOR).filter(Boolean)) {
    const found =
      (yield* searchDocuments(
        ctx,
        "searchableText",
        part,
        { archived: "any", userId },
        1
      )).length > 0 ||
      (yield* searchTextContents(ctx, part, { userId }, 1)).length > 0;
    if (!found) {
      return false;
    }
  }
  return true;
});

/**
 * The search someone may have meant, if any. `findsWords` runs a search the
 * way this one ran, so only a suggestion that finds a card is offered.
 */
export const suggestSpelling = Effect.fn("search.suggestSpelling")(function* <
  E,
>(
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  search: string,
  findsWords: (suggestion: string) => Effect.Effect<boolean, E>
): Effect.fn.Return<Option.Option<string>, E> {
  const words = [...new Set(parseSearchQuery(search).terms)]
    .filter(
      (term) =>
        term.length >= MIN_WORD_LENGTH &&
        term.length <= MAX_WORD_LENGTH &&
        !ONLY_DIGITS.test(term)
    )
    .slice(0, MAX_CORRECTED_WORDS);
  const unknown = yield* Effect.filter(words, (word) =>
    Effect.map(isKnown(ctx, ctx.teakUserId ?? "", word), (known) => !known)
  );
  if (unknown.length === 0) {
    return Option.none();
  }
  const read = libraryVocabulary(ctx);
  const vocabulary = yield* ctx.vault.readCache?.vocabulary(read) ?? read;
  const suggestion = respell(search, unknown, vocabulary);
  return Option.isSome(suggestion) && (yield* findsWords(suggestion.value))
    ? suggestion
    : Option.none();
});
