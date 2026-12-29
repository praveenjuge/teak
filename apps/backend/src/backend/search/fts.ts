import { Effect } from "effect";
import type { Doc } from "../documents/model";
import type { ReadContext } from "../reads/context";
import { documentsOfRows } from "../reads/documents";
import type { AnyTable, Column } from "../schema/table";
import { cardSearchDocuments, cardTextContents } from "../vault/schema";
import { and, eq, type Fragment, raw, sql } from "../vault/sqlExpr";
import { vaultQuery } from "../vault/vaultSql";
import { flagEquals } from "./common";

// Keyword search on the vault's FTS5 indexes
// (migrations/vault/0002_card_search_fts.sql). A query splits into terms on
// whitespace and punctuation, drops a term of 32 bytes or more, lowercases the
// rest, keeps 16, and finds documents holding any of them, the last as a
// prefix, ranked by relevance (BM25, newest first on a tie), at most 1,024.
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

const WORD_SEPARATOR = /[^\p{Alphabetic}\p{N}'\u2019]+/u;

/** The shortest part of a word like "mom's" that is searched by itself. */
const MIN_WORD_PART = 3;

interface SearchTerms {
  /** Terms found anywhere in the text, by substring. */
  anywhere: string[];
  /** Terms the index finds, as FTS5 phrases. */
  indexed: string[];
}

const fitsIndex = (term: string) => utf8.encode(term).length < MAX_TERM_BYTES;

/**
 * An FTS5 phrase for each way a word is searched. The index splits a word at
 * its apostrophe, so "mom's" is the phrase "mom s", or "mom" alone: a bare
 * "s" as a prefix would find nearly every card.
 */
const indexedForms = (word: string): string[] => {
  const parts = word.split(TERM_SEPARATOR).filter(Boolean);
  if (parts.length < 2) {
    return parts.filter(fitsIndex);
  }
  return [
    ...(parts.every(fitsIndex) ? [parts.join(" ")] : []),
    ...parts.filter((part) => part.length >= MIN_WORD_PART && fitsIndex(part)),
  ];
};

const searchTerms = (text: string): SearchTerms => {
  const terms: SearchTerms = { anywhere: [], indexed: [] };
  const words = text
    .toLowerCase()
    .split(WORD_SEPARATOR)
    .map((word) => ({
      forms: UNSPACED_SCRIPT.test(word) ? [] : indexedForms(word),
      word,
    }))
    .filter(({ forms, word }) => forms.length > 0 || UNSPACED_SCRIPT.test(word))
    .slice(0, MAX_TERMS);
  for (const [index, { forms, word }] of words.entries()) {
    if (forms.length === 0) {
      terms.anywhere.push(word);
    }
    const prefix = index === words.length - 1 ? "*" : "";
    terms.indexed.push(...forms.map((form) => `"${form}"${prefix}`));
  }
  return terms;
};

const matchOf = (column: string, { indexed }: SearchTerms): string | null =>
  indexed.length === 0 ? null : `{${column}} : (${indexed.join(" OR ")})`;

export const ftsQuery = (column: string, text: string): string | null =>
  matchOf(column, searchTerms(text));

const matching = Effect.fnUntraced(function* <T>(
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
  const terms = searchTerms(options.text);
  const match = matchOf(column.name, terms);
  const limit = Math.min(options.limit, SEARCH_INDEX_RESULT_LIMIT);
  if (limit <= 0 || !(match || terms.anywhere.length > 0)) {
    return [];
  }
  const fts = raw(options.fts);
  const where = options.where ?? sql`1`;
  if (terms.anywhere.length === 0) {
    return documentsOfRows<T>(
      content,
      yield* vaultQuery(
        ctx.vault,
        sql`SELECT ${content}.* FROM ${fts} JOIN ${content} ON ${seq} = ${fts}.rowid WHERE ${fts} MATCH ${match} AND ${where} ORDER BY bm25(${fts}), ${creationTime} DESC LIMIT ${limit}`
      )
    );
  }
  // How many of the terms a document holds stands in for BM25, which only
  // ranks what the index matched.
  const holds = [
    ...terms.anywhere.map(
      (term) => sql`(instr(lower(${column}), ${term}) > 0)`
    ),
    ...(match
      ? [
          sql`(${seq} IN (SELECT rowid FROM ${fts} WHERE ${fts} MATCH ${match}))`,
        ]
      : []),
  ];
  const held = holds.reduce((sum, term) => sql`${sum} + ${term}`);
  return documentsOfRows<T>(
    content,
    yield* vaultQuery(
      ctx.vault,
      sql`SELECT * FROM (SELECT ${content}.*, ${held} AS terms_held FROM ${content} WHERE ${where}) WHERE terms_held > 0 ORDER BY terms_held DESC, creation_time DESC LIMIT ${limit}`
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
