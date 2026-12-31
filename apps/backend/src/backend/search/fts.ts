import { singularForms } from "@teak/shared/search/wordForms";
import { Effect } from "effect";
import type { Doc } from "../documents/model";
import type { ReadContext } from "../reads/context";
import { documentsOfRows } from "../reads/documents";
import type { AnyTable, Column } from "../schema/table";
import { cardSearchDocuments, cardTextContents } from "../vault/schema";
import { and, eq, type Fragment, raw, sql } from "../vault/sqlExpr";
import { vaultQuery } from "../vault/vaultSql";
import { flagEquals } from "./common";
import type { VaultDoc } from "../writes/store";

// Keyword search on the vault's FTS5 indexes
// (migrations/vault/0002_card_search_fts.sql). A query splits into terms on
// whitespace and punctuation, drops a term of 32 bytes or more, lowercases the
// rest, keeps 16, and finds documents holding any of them, the last as a
// prefix and a plural in the singular too, ranked by relevance (BM25, newest first on a tie), at most 1,024.
//
// The index only finds a word from its start, and it keeps an unspaced run of
// Chinese, Japanese or Thai as one word, so those terms are looked for anywhere
// in the text instead.

export type CardSearchDocument = Doc<"cardSearchDocuments">;
export type CardTextContent = Doc<"cardTextContents">;

export const SEARCH_INDEX_RESULT_LIMIT = 1024;

const MAX_TERMS = 16;
/** `MAX_TEXT_TERM_LENGTH`: tantivy's `RemoveLongFilter` drops a term this
 * many UTF-8 bytes or longer, before lowercasing. */
const MAX_TERM_BYTES = 32;
const utf8 = new TextEncoder();
// A term ends at any character that isn't Rust's `char::is_alphanumeric`: the Unicode
// Alphabetic property or a number. Alphabetic covers most combining marks,
// such as Thai and Devanagari vowel signs, so a word keeps them; a virama
// isn't Alphabetic and splits it, as there.
export const TERM_SEPARATOR = /[^\p{Alphabetic}\p{N}]+/u;

/** Scripts written without spaces between words, and Korean, which joins
 * particles and compounds to a word. */
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Keeps a word's marks and apostrophes, such as the tone mark in "น้ำ". */
const WORD_SEPARATOR = /[^\p{Alphabetic}\p{N}\p{M}'\u2019]+/u;
const EDGE_APOSTROPHES = /^['\u2019]+|['\u2019]+$/g;
const INDEXED_WORD_SEPARATOR = /[^\p{Alphabetic}\p{N}'\u2019]+/u;

/**
 * The shortest part of a word like "mom's" that is searched by itself, or
 * that a longer word may start with: "it's" isn't the start of "it should".
 */
const MIN_WORD_PART = 3;

/** Names like "rock'n'roll" have three parts; the rest of a longer one is left. */
const MAX_WORD_PARTS = 4;

interface SearchWord {
  /** Look for the word anywhere in the text too, not only in the index. */
  anywhere: boolean;
  /** What the index may hold for it, each an FTS5 phrase. */
  forms: string[];
  word: string;
}

const fitsIndex = (term: string) => utf8.encode(term).length < MAX_TERM_BYTES;

/**
 * The index splits a word at its apostrophe, so "mom's" is that phrase, or
 * "mom" alone: a bare "s" as a prefix would find nearly every card.
 */
const indexedForms = (word: string): string[] => {
  const parts = word
    .split(TERM_SEPARATOR)
    .filter(Boolean)
    .slice(0, MAX_WORD_PARTS);
  if (parts.length < 2) {
    return parts.filter(fitsIndex);
  }
  return [
    ...(parts.every(fitsIndex) ? [parts.join("'")] : []),
    ...parts.filter((part) => part.length >= MIN_WORD_PART && fitsIndex(part)),
  ];
};

// Words are split before they are lowercased, which gives "İ" a separate dot.
const searchWords = (text: string): SearchWord[] =>
  text
    .split(WORD_SEPARATOR)
    .map((word) => word.replace(EDGE_APOSTROPHES, ""))
    .flatMap((word): SearchWord[] =>
      UNSPACED_SCRIPT.test(word)
        ? // The index also folds letters SQLite's `lower` leaves, as in "東京CAFÉ".
          [{ anywhere: true, forms: [word], word }]
        : word
            .split(INDEXED_WORD_SEPARATOR)
            .map((part) => part.replace(EDGE_APOSTROPHES, ""))
            .map((part) => ({
              anywhere: false,
              forms: indexedForms(part),
              word: part,
            }))
    )
    .filter(({ forms }) => forms.length > 0)
    .slice(0, MAX_TERMS)
    .map(({ anywhere, forms, word }) => ({
      anywhere,
      forms: forms.map((form) => form.toLowerCase()),
      word: word.toLowerCase(),
    }));

const isWordStart = (form: string): boolean => {
  const parts = form.split(/['\u2019]/);
  return parts.length < 2 || (parts.at(-1)?.length ?? 0) >= MIN_WORD_PART;
};

/** An FTS5 query for any of `words`, the search's last word as a prefix. */
const matchOf = (
  column: string,
  words: readonly SearchWord[],
  last: SearchWord | undefined
): string =>
  `{${column}} : (${words
    .flatMap((word) => [
      ...word.forms.map(
        (form) => `"${form}"${word === last && isWordStart(form) ? "*" : ""}`
      ),
      // Whole, never a prefix: "cats" finds "cat", not "category".
      ...singularForms(word.word).map((form) => `"${form}"`),
    ])
    .join(" OR ")})`;

export const ftsQuery = (column: string, text: string): string | null => {
  const words = searchWords(text);
  return words.length === 0 ? null : matchOf(column, words, words.at(-1));
};

const matching = Effect.fnUntraced(function* <T extends VaultDoc>(
  ctx: Pick<ReadContext, "vault">,
  options: {
    column: Column;
    content: AnyTable;
    creationTime: Column;
    fts: "card_search_fts" | "card_text_fts";
    limit: number;
    seq: Column;
    text: string;
    where: Fragment | undefined;
  }
): Effect.fn.Return<T[]> {
  const { column, content, creationTime, seq } = options;
  const words = searchWords(options.text);
  const last = words.at(-1);
  const limit = Math.min(options.limit, SEARCH_INDEX_RESULT_LIMIT);
  if (limit <= 0 || words.length === 0) {
    return [];
  }
  const fts = raw(options.fts);
  const where = options.where ?? sql`1`;
  if (!words.some(({ anywhere }) => anywhere)) {
    const match = matchOf(column.name, words, last);
    return documentsOfRows<T>(
      content,
      yield* vaultQuery(
        ctx.vault,
        sql`SELECT ${content}.* FROM ${fts} JOIN ${content} ON ${seq} = ${fts}.rowid WHERE ${fts} MATCH ${match} AND ${where} ORDER BY bm25(${fts}), ${creationTime} DESC LIMIT ${limit}`
      )
    );
  }
  // How many of the words a document holds stands in for BM25, which only
  // ranks what the index matched.
  const held = words
    .map((word) => {
      const indexed = sql`${seq} IN (SELECT rowid FROM ${fts} WHERE ${fts} MATCH ${matchOf(column.name, [word], last)})`;
      return word.anywhere
        ? sql`(instr(lower(${column}), ${word.word}) > 0 OR ${indexed})`
        : sql`(${indexed})`;
    })
    .reduce((sum, word) => sql`${sum} + ${word}`);
  return documentsOfRows<T>(
    content,
    yield* vaultQuery(
      ctx.vault,
      sql`SELECT * FROM (SELECT ${content}.*, ${held} AS words_held, ${creationTime} AS made_at FROM ${content} WHERE ${where}) WHERE words_held > 0 ORDER BY words_held DESC, made_at DESC LIMIT ${limit}`
    )
  );
});

export interface SearchDocumentFilters {
  archived: true | undefined | "any";
  includeHidden?: boolean;
  isDeleted?: boolean;
  isFavorited?: boolean;
  type?: string;
  urlHost?: string;
  userId: string;
}

const documentFilters = (filters: SearchDocumentFilters) =>
  and(
    flagEquals(
      cardSearchDocuments.isDeleted,
      filters.isDeleted ? true : undefined
    ),
    ...(filters.archived === "any"
      ? []
      : [flagEquals(cardSearchDocuments.isArchived, filters.archived)]),
    ...(filters.type === undefined
      ? []
      : [eq(cardSearchDocuments.type, filters.type)]),
    ...(filters.isFavorited === undefined
      ? []
      : [
          flagEquals(
            cardSearchDocuments.isFavorited,
            filters.isFavorited ? true : undefined
          ),
        ]),
    ...(filters.urlHost === undefined
      ? []
      : [eq(cardSearchDocuments.urlHost, filters.urlHost)]),
    ...(filters.includeHidden
      ? []
      : [flagEquals(cardSearchDocuments.isHidden, undefined)])
  );

export const searchDocuments = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  field: "searchableText" | "ocrText",
  text: string,
  filters: SearchDocumentFilters,
  limit: number
): Effect.fn.Return<CardSearchDocument[]> {
  return yield* matching<CardSearchDocument>(ctx, {
    column: cardSearchDocuments[field],
    content: cardSearchDocuments,
    creationTime: cardSearchDocuments.creationTime,
    fts: "card_search_fts",
    limit,
    seq: cardSearchDocuments.seq,
    text,
    where: documentFilters(filters),
  });
});

export const searchTextContents = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  text: string,
  filters: { kind?: string; userId: string },
  limit: number
): Effect.fn.Return<CardTextContent[]> {
  return yield* matching<CardTextContent>(ctx, {
    column: cardTextContents.text,
    content: cardTextContents,
    creationTime: cardTextContents.creationTime,
    fts: "card_text_fts",
    limit,
    seq: cardTextContents.seq,
    text,
    where: and(
      ...(filters.kind === undefined
        ? []
        : [eq(cardTextContents.kind, filters.kind)])
    ),
  });
});
