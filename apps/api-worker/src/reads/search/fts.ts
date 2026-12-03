import type { Doc } from "@teak/convex/_generated/dataModel";
import { and, eq, getTableColumns, type SQL, sql } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { cardSearchDocuments, cardTextContents } from "../../vault/schema";
import type { ReadContext } from "../context";
import { documentsFrom } from "../documents";
import { flagEquals } from "./common";

// Convex keyword search (`withSearchIndex`) on the vault's FTS5 indexes
// (migrations/vault/0002_card_search_fts.sql). Convex splits the query into
// terms on whitespace and punctuation, drops a term of 32 bytes or more,
// lowercases the rest, keeps 16, and finds documents holding any of them,
// the last as a prefix, ranked by relevance (BM25, newest first on a tie), at most 1,024.
// FTS5 matches the same documents; its ranking may differ.

export type CardSearchDocument = Doc<"cardSearchDocuments">;
export type CardTextContent = Doc<"cardTextContents">;

/** How many documents one Convex search reads at most. */
export const SEARCH_INDEX_RESULT_LIMIT = 1024;

const MAX_TERMS = 16;
/** `MAX_TEXT_TERM_LENGTH`: tantivy's `RemoveLongFilter` drops a term this
 * many UTF-8 bytes or longer, before lowercasing. */
const MAX_TERM_BYTES = 32;
const utf8 = new TextEncoder();
// Convex's tokenizer (tantivy's `SimpleTokenizer`) ends a term at any
// character that isn't Rust's `char::is_alphanumeric`: the Unicode
// Alphabetic property or a number. Alphabetic covers most combining marks,
// such as Thai and Devanagari vowel signs, so a word keeps them; a virama
// isn't Alphabetic and splits it, as there.
const TERM_SEPARATOR = /[^\p{Alphabetic}\p{N}]+/u;

/**
 * The FTS5 query for a Convex search string, or null when it has no terms
 * (Convex finds nothing then).
 */
export const ftsQuery = (column: string, text: string): string | null => {
  const terms = text
    .split(TERM_SEPARATOR)
    .filter((term) => term && utf8.encode(term).length < MAX_TERM_BYTES)
    .map((term) => term.toLowerCase())
    .slice(0, MAX_TERMS);
  if (terms.length === 0) {
    return null;
  }
  const parts = terms.map(
    (term, index) => `"${term}"${index === terms.length - 1 ? "*" : ""}`
  );
  return `{${column}} : (${parts.join(" OR ")})`;
};

const selectColumns = (table: SQLiteTable) =>
  sql.join(Object.values(getTableColumns(table)), sql`, `);

const matching = <T>(
  ctx: Pick<ReadContext, "vault">,
  options: {
    content: SQLiteTable;
    fts: "card_search_fts" | "card_text_fts";
    match: string;
    seq: SQL;
    creationTime: SQL;
    where: SQL | undefined;
    limit: number;
  }
): T[] => {
  const fts = sql.raw(options.fts);
  const rows = ctx.vault.values<unknown[]>(
    sql`SELECT ${selectColumns(options.content)} FROM ${fts} JOIN ${options.content} ON ${options.seq} = ${fts}.rowid WHERE ${fts} MATCH ${options.match} AND ${options.where ?? sql`1`} ORDER BY bm25(${fts}), ${options.creationTime} DESC LIMIT ${options.limit}`
  );
  return documentsFrom<T>(options.content, rows as unknown[][]);
};

/** The search index's filter fields (`filterSearchIndex`). */
export interface SearchDocumentFilters {
  /** `"any"` leaves the archive state out of the filter. */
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
    eq(cardSearchDocuments.userId, filters.userId),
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

/**
 * Search documents whose `searchableText` (or `ocrText`) holds a term of
 * `text`, in relevance order, as `search_searchableText` (`search_ocrText`)
 * finds them.
 */
export const searchDocuments = (
  ctx: Pick<ReadContext, "vault">,
  field: "searchableText" | "ocrText",
  text: string,
  filters: SearchDocumentFilters,
  limit: number
): CardSearchDocument[] => {
  const match = ftsQuery(
    field === "ocrText" ? "ocr_text" : "searchable_text",
    text
  );
  if (!match || limit <= 0) {
    return [];
  }
  return matching<CardSearchDocument>(ctx, {
    content: cardSearchDocuments,
    fts: "card_search_fts",
    match,
    seq: sql`${cardSearchDocuments.seq}`,
    creationTime: sql`${cardSearchDocuments.creationTime}`,
    where: documentFilters(filters),
    limit: Math.min(limit, SEARCH_INDEX_RESULT_LIMIT),
  });
};

/**
 * Text rows (documents', articles', transcripts') holding a term of `text`,
 * as `search_text` and `search_text_by_kind` find them.
 */
export const searchTextContents = (
  ctx: Pick<ReadContext, "vault">,
  text: string,
  filters: { kind?: string; userId: string },
  limit: number
): CardTextContent[] => {
  const match = ftsQuery("text", text);
  if (!match || limit <= 0) {
    return [];
  }
  return matching<CardTextContent>(ctx, {
    content: cardTextContents,
    fts: "card_text_fts",
    match,
    seq: sql`${cardTextContents.seq}`,
    creationTime: sql`${cardTextContents.creationTime}`,
    where: and(
      eq(cardTextContents.userId, filters.userId),
      ...(filters.kind === undefined
        ? []
        : [eq(cardTextContents.kind, filters.kind)])
    ),
    limit: Math.min(limit, SEARCH_INDEX_RESULT_LIMIT),
  });
};
