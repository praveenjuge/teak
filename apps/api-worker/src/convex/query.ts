import { compareValues, jsonToConvex, type Value } from "convex/values";
import {
  type ConvexDocument,
  decodeRow,
  type Row,
  type SqlValue,
} from "../copy/codec";
import { type Column, type TableDef, tableDef } from "./tables";

// Convex queries, as `convex/server` serializes them (`QueryImpl`), run on
// the vault's SQLite and D1. SQL narrows each read with what it can say
// exactly (a scalar column against a value of its type) and keeps Convex's
// index order; every range condition is checked again on the decoded
// document with Convex's own value order, and `.filter()` runs on documents
// as Convex runs it. Ranges whose order SQL can't keep (an index over a
// JSON field) are read whole and sorted with Convex's order.

/** Runs SQL on one home: the vault's own SQLite or D1. */
export interface SqlRunner {
  all: (sql: string, params: SqlValue[]) => Promise<Row[]>;
  /** The vault's SQLite answers synchronously; D1 can't. */
  allSync?: (sql: string, params: SqlValue[]) => Row[];
}

export interface Homes {
  global: SqlRunner;
  vault: SqlRunner;
}

type RangeType = "Eq" | "Gt" | "Gte" | "Lt" | "Lte";

interface RangeExpression {
  fieldPath: string;
  type: RangeType;
  value: unknown;
}

interface SearchFilter {
  fieldPath: string;
  type: "Eq" | "Search";
  value: unknown;
}

export interface SerializedQuery {
  operators: ({ filter: unknown } | { limit: number })[];
  source:
    | { order: "asc" | "desc" | null; tableName: string; type: "FullTableScan" }
    | {
        indexName: string;
        order: "asc" | "desc" | null;
        range: RangeExpression[];
        type: "IndexRange";
      }
    | { filters: SearchFilter[]; indexName: string; type: "Search" };
}

/** Convex's JSON for a value that may be `undefined`. */
const fromJson = (value: unknown): Value | undefined =>
  value !== null &&
  typeof value === "object" &&
  "$undefined" in (value as Record<string, unknown>)
    ? undefined
    : jsonToConvex(value as never);

const quote = (name: string) => `"${name}"`;

/** A field's value in a document, following a dotted path. */
export const fieldValue = (
  document: Record<string, Value | undefined>,
  path: string
): Value | undefined => {
  let value: Value | undefined = document;
  for (const part of path.split(".")) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return;
    }
    value = (value as Record<string, Value | undefined>)[part];
  }
  return value;
};

const compare = (a: Value | undefined, b: Value | undefined) =>
  compareValues(a as Value, b as Value);

// Filter expressions (`filter_builder_impl` in convex/server).
const evaluate = (
  document: Record<string, Value | undefined>,
  expression: unknown
): Value | undefined => {
  const node = expression as Record<string, unknown>;
  if ("$field" in node) {
    return fieldValue(document, node.$field as string);
  }
  if ("$literal" in node) {
    return fromJson(node.$literal);
  }
  const pair = (key: string) =>
    (node[key] as unknown[]).map((inner) => evaluate(document, inner)) as [
      Value | undefined,
      Value | undefined,
    ];
  const [key] = Object.keys(node);
  switch (key) {
    case "$eq":
      return compare(...pair(key)) === 0;
    case "$neq":
      return compare(...pair(key)) !== 0;
    case "$lt":
      return compare(...pair(key)) < 0;
    case "$lte":
      return compare(...pair(key)) <= 0;
    case "$gt":
      return compare(...pair(key)) > 0;
    case "$gte":
      return compare(...pair(key)) >= 0;
    case "$and":
      return (node.$and as unknown[]).every(
        (inner) => evaluate(document, inner) === true
      );
    case "$or":
      return (node.$or as unknown[]).some(
        (inner) => evaluate(document, inner) === true
      );
    case "$not":
      return evaluate(document, node.$not) !== true;
    case "$neg":
      return -(evaluate(document, node.$neg) as number);
    case "$add":
    case "$sub":
    case "$mul":
    case "$div":
    case "$mod": {
      const [a, b] = pair(key) as [number, number];
      if (key === "$add") {
        return a + b;
      }
      if (key === "$sub") {
        return a - b;
      }
      if (key === "$mul") {
        return a * b;
      }
      if (key === "$div") {
        return a / b;
      }
      return a % b;
    }
    default:
      throw new Error(`Unsupported filter expression: ${key}`);
  }
};

const columnFor = (table: TableDef, field: string): Column | undefined =>
  field.includes(".") ? undefined : table.columns.get(field);

/** A value as SQL can compare it to `column`, or undefined when it can't. */
const sqlValue = (
  column: Column,
  value: Value | undefined
): SqlValue | undefined => {
  if (column.nullIsValue) {
    return;
  }
  switch (column.kind) {
    case "string":
      return typeof value === "string" ? value : undefined;
    case "number":
      return typeof value === "number" && Number.isFinite(value)
        ? value
        : undefined;
    case "boolean":
      return typeof value === "boolean" ? Number(value) : undefined;
    default:
      return;
  }
};

const SQL_OPERATOR: Record<RangeType, string> = {
  Eq: "=",
  Gt: ">",
  Gte: ">=",
  Lt: "<",
  Lte: "<=",
};

interface Condition {
  field: string;
  type: RangeType;
  value: Value | undefined;
}

const matchesConditions = (
  document: Record<string, Value | undefined>,
  conditions: Condition[]
) =>
  conditions.every(({ field, type, value }) => {
    const order = compare(fieldValue(document, field), value);
    switch (type) {
      case "Eq":
        return order === 0;
      case "Gt":
        return order > 0;
      case "Gte":
        return order >= 0;
      case "Lt":
        return order < 0;
      default:
        return order <= 0;
    }
  });

const whereClause = (table: TableDef, conditions: Condition[]) => {
  const clauses: string[] = [];
  const params: SqlValue[] = [];
  for (const { field, type, value } of conditions) {
    const column = columnFor(table, field);
    if (!column) {
      continue;
    }
    if (type === "Eq" && value === undefined && !column.nullIsValue) {
      clauses.push(`${quote(column.column)} IS NULL`);
      continue;
    }
    const sql = column ? sqlValue(column, value) : undefined;
    if (sql === undefined) {
      continue;
    }
    // A missing field sorts first in Convex, as SQL NULL does in SQLite,
    // but `NULL < ?` is never true in SQL: leave lower bounds to the check.
    if (type === "Lt" || type === "Lte") {
      clauses.push(
        `(${quote(column.column)} IS NULL OR ${quote(column.column)} ${SQL_OPERATOR[type]} ?)`
      );
    } else {
      clauses.push(`${quote(column.column)} ${SQL_OPERATOR[type]} ?`);
    }
    params.push(sql);
  }
  return {
    sql: clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "",
    params,
  };
};

/** A decoded document, in both Convex's JSON form and as values. */
export interface Read {
  json: ConvexDocument;
  value: Record<string, Value | undefined>;
}

const read = (table: TableDef, row: Row): Read => {
  const json = decodeRow(table.codec, row);
  return { json, value: jsonToConvex(json as never) as Record<string, Value> };
};

const homeOf = (homes: Homes, table: TableDef) =>
  table.home === "vault" ? homes.vault : homes.global;

interface Plan {
  conditions: Condition[];
  filters: unknown[];
  limit: number | null;
  order: "asc" | "desc";
  sortFields: string[];
  table: TableDef;
}

const planOf = (query: SerializedQuery): Plan => {
  const filters: unknown[] = [];
  let limit: number | null = null;
  for (const operator of query.operators) {
    if ("filter" in operator) {
      filters.push(operator.filter);
    } else if (limit === null) {
      limit = operator.limit;
    }
  }
  const { source } = query;
  if (source.type === "FullTableScan") {
    return {
      conditions: [],
      filters,
      limit,
      order: source.order ?? "asc",
      sortFields: ["_creationTime", "_id"],
      table: tableDef(source.tableName),
    };
  }
  if (source.type === "Search") {
    throw new Error("a search has no index plan");
  }
  const [tableName = "", indexName = ""] = source.indexName.split(".");
  const table = tableDef(tableName);
  const index = table.indexes.get(indexName);
  if (!index) {
    throw new Error(
      `Index ${tableName}.${indexName} not found in the schema teak-api reads`
    );
  }
  return {
    conditions: source.range.map((expression) => ({
      field: expression.fieldPath,
      type: expression.type,
      value: fromJson(expression.value),
    })),
    filters,
    limit,
    order: source.order ?? "asc",
    sortFields: index.fields,
    table,
  };
};

const sqlOrder = (plan: Plan): string | null => {
  const columns: string[] = [];
  for (const field of plan.sortFields) {
    const column = columnFor(plan.table, field);
    if (!column || column.kind === "json" || column.nullIsValue) {
      return null;
    }
    columns.push(
      `${quote(column.column)} ${plan.order === "asc" ? "ASC" : "DESC"}`
    );
  }
  return columns.join(", ");
};

const compareBySort = (plan: Plan, a: Read, b: Read) => {
  for (const field of plan.sortFields) {
    const order = compare(
      fieldValue(a.value, field),
      fieldValue(b.value, field)
    );
    if (order !== 0) {
      return plan.order === "asc" ? order : -order;
    }
  }
  return 0;
};

const passesFilters = (plan: Plan, document: Read) =>
  matchesConditions(document.value, plan.conditions) &&
  plan.filters.every((filter) => evaluate(document.value, filter) === true);

const FIRST_BATCH = 16;
const MAX_BATCH = 1024;

/**
 * Every document in a plan's index range, in index order, read in growing
 * batches so `.first()` reads a few rows and `.collect()` few round trips.
 * Filters aren't applied here.
 */
async function* scanRange(homes: Homes, plan: Plan): AsyncGenerator<Read> {
  const home = homeOf(homes, plan.table);
  const where = whereClause(plan.table, plan.conditions);
  const order = sqlOrder(plan);
  const base = `SELECT * FROM ${quote(plan.table.codec.name)}${where.sql}`;
  if (order === null) {
    const rows = await home.all(base, where.params);
    const documents = rows.map((row) => read(plan.table, row));
    documents.sort((a, b) => compareBySort(plan, a, b));
    yield* documents;
    return;
  }
  let offset = 0;
  let batch = FIRST_BATCH;
  for (;;) {
    const rows = await home.all(`${base} ORDER BY ${order} LIMIT ? OFFSET ?`, [
      ...where.params,
      batch,
      offset,
    ]);
    for (const row of rows) {
      yield read(plan.table, row);
    }
    if (rows.length < batch) {
      return;
    }
    offset += rows.length;
    batch = Math.min(batch * 4, MAX_BATCH);
  }
}

// Search (`withSearchIndex`): FTS5 in the vault. Convex matches any of the
// query's terms, the last as a prefix, and ranks by relevance (BM25); FTS5
// does the same with its own BM25, so the order can differ (the plan's
// "Search ranking" risk) but not which documents match.

/** Convex's search limit: a search reads at most this many documents. */
export const SEARCH_RESULT_LIMIT = 1024;
const MAX_SEARCH_TERMS = 16;

/** The terms of a search query, as Convex's tokenizer splits them. */
export const searchTerms = (query: string): string[] =>
  (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(
    0,
    MAX_SEARCH_TERMS
  );

const ftsQuery = (column: string, terms: string[]) => {
  const quoted = terms.map(
    (term, index) => `"${term}"${index === terms.length - 1 ? "*" : ""}`
  );
  return `{${column}} : (${quoted.join(" OR ")})`;
};

async function searchDocuments(
  homes: Homes,
  source: Extract<SerializedQuery["source"], { type: "Search" }>
): Promise<Read[]> {
  const [tableName = "", indexName = ""] = source.indexName.split(".");
  const table = tableDef(tableName);
  const index = table.searchIndexes.get(indexName);
  if (!index || table.home !== "vault") {
    throw new Error(
      `Search index ${source.indexName} isn't served by teak-api`
    );
  }
  const search = source.filters.find((filter) => filter.type === "Search");
  const terms = searchTerms(String(search?.value ?? ""));
  if (terms.length === 0) {
    return [];
  }
  const conditions: Condition[] = source.filters
    .filter((filter) => filter.type === "Eq")
    .map((filter) => ({
      field: filter.fieldPath,
      type: "Eq" as const,
      value: fromJson(filter.value),
    }));
  const where = whereClause(table, conditions);
  const content = quote(table.codec.name);
  const fts = index.fts.table;
  const rows = await homes.vault.all(
    `SELECT ${content}.* FROM ${fts} JOIN ${content} ON ${content}."seq" = ${fts}.rowid WHERE ${fts} MATCH ?${where.sql.replace(" WHERE ", " AND ")} ORDER BY bm25(${fts}), ${content}."creation_time" DESC LIMIT ?`,
    [ftsQuery(index.fts.column, terms), ...where.params, SEARCH_RESULT_LIMIT]
  );
  return rows
    .map((row) => read(table, row))
    .filter((document) => matchesConditions(document.value, conditions));
}

/** A query's results as Convex would stream them: filtered and limited. */
export async function* runQuery(
  homes: Homes,
  query: SerializedQuery
): AsyncGenerator<Read> {
  if (query.source.type === "Search") {
    const filters = query.operators.flatMap((operator) =>
      "filter" in operator ? [operator.filter] : []
    );
    const limitOperator = query.operators.find(
      (operator): operator is { limit: number } => "limit" in operator
    );
    let left = limitOperator?.limit ?? Number.POSITIVE_INFINITY;
    for (const document of await searchDocuments(homes, query.source)) {
      if (left <= 0) {
        return;
      }
      if (
        filters.every((filter) => evaluate(document.value, filter) === true)
      ) {
        left -= 1;
        yield document;
      }
    }
    return;
  }
  const plan = planOf(query);
  let left = plan.limit ?? Number.POSITIVE_INFINITY;
  if (left <= 0) {
    return;
  }
  for await (const document of scanRange(homes, plan)) {
    if (passesFilters(plan, document)) {
      yield document;
      left -= 1;
      if (left <= 0) {
        return;
      }
    }
  }
}

// Pagination (`.paginate()`): a cursor holds the sort key of the last
// document a page read, so the next page starts after it even when rows
// were added or removed in between. Search pages hold an offset. Cursors are
// teak-api's own; one Convex wrote is refused as invalid, as Convex refuses
// one it can't read.

export interface PageArgs {
  cursor: string | null;
  endCursor?: string | null;
  maximumRowsRead?: number | null;
  pageSize: number;
  query: SerializedQuery;
}

export interface PageResult {
  continueCursor: string;
  isDone: boolean;
  page: ConvexDocument[];
  pageStatus: null;
  splitCursor: null;
}

const CURSOR_PREFIX = "tk1.";
const END_CURSOR = `${CURSOR_PREFIX}end`;

type CursorState =
  | { key: unknown[]; kind: "after" }
  | { kind: "end" }
  | { kind: "offset"; offset: number }
  | { kind: "start" };

/** A cursor this runtime can't read, named as Convex names it. */
export class InvalidCursorError extends Error {
  constructor() {
    super("InvalidCursor: the pagination cursor is invalid");
    this.name = "InvalidCursorError";
  }
}

const decodeCursor = (cursor: string | null | undefined): CursorState => {
  if (!cursor) {
    return { kind: "start" };
  }
  if (cursor === END_CURSOR) {
    return { kind: "end" };
  }
  if (!cursor.startsWith(CURSOR_PREFIX)) {
    throw new InvalidCursorError();
  }
  try {
    const state = JSON.parse(atob(cursor.slice(CURSOR_PREFIX.length))) as
      | { k: unknown[] }
      | { o: number };
    if ("o" in state && Number.isInteger(state.o) && state.o >= 0) {
      return { kind: "offset", offset: state.o };
    }
    if ("k" in state && Array.isArray(state.k)) {
      return { kind: "after", key: state.k };
    }
  } catch {
    // Falls through to the error below.
  }
  throw new InvalidCursorError();
};

const encodeCursor = (state: { k: unknown[] } | { o: number }) =>
  `${CURSOR_PREFIX}${btoa(JSON.stringify(state))}`;

/** The sort key of a document, in Convex's JSON form. */
const sortKey = (plan: Plan, document: Read): unknown[] =>
  plan.sortFields.map((field) => {
    let value: unknown = document.json;
    for (const part of field.split(".")) {
      value =
        value && typeof value === "object"
          ? (value as Record<string, unknown>)[part]
          : undefined;
    }
    return value === undefined ? { $undefined: null } : value;
  });

const isAfter = (plan: Plan, document: Read, key: unknown[]) => {
  for (const [index, field] of plan.sortFields.entries()) {
    const order = compare(
      fieldValue(document.value, field),
      fromJson(key[index])
    );
    if (order !== 0) {
      return plan.order === "asc" ? order > 0 : order < 0;
    }
  }
  return false;
};

/** One page of a query. */
export const runPage = async (
  homes: Homes,
  { cursor, endCursor, pageSize, query, maximumRowsRead }: PageArgs
): Promise<PageResult> => {
  const state = decodeCursor(cursor);
  // A page with an end runs from `cursor` through `endCursor` whatever its
  // size, so a client can reload a page it holds without a gap or overlap.
  const end = endCursor ? decodeCursor(endCursor) : null;
  const done = (page: ConvexDocument[]): PageResult => ({
    page,
    isDone: true,
    continueCursor: END_CURSOR,
    splitCursor: null,
    pageStatus: null,
  });
  if (state.kind === "end") {
    return done([]);
  }
  if (query.source.type === "Search") {
    const offset = state.kind === "offset" ? state.offset : 0;
    if (state.kind === "after") {
      throw new InvalidCursorError();
    }
    const all: Read[] = [];
    for await (const document of runQuery(homes, query)) {
      all.push(document);
    }
    const page = all.slice(offset, offset + pageSize);
    const next = offset + page.length;
    return next >= all.length
      ? done(page.map((document) => document.json))
      : {
          page: page.map((document) => document.json),
          isDone: false,
          continueCursor: encodeCursor({ o: next }),
          splitCursor: null,
          pageStatus: null,
        };
  }
  if (state.kind === "offset" || end?.kind === "offset") {
    throw new InvalidCursorError();
  }
  const plan = planOf(query);
  if (end) {
    const page: ConvexDocument[] = [];
    for await (const document of scanRange(homes, plan)) {
      if (state.kind === "after" && !isAfter(plan, document, state.key)) {
        continue;
      }
      if (end.kind === "after" && isAfter(plan, document, end.key)) {
        break;
      }
      if (passesFilters(plan, document)) {
        page.push(document.json);
      }
    }
    return {
      page,
      isDone: end.kind !== "after",
      continueCursor: endCursor ?? END_CURSOR,
      splitCursor: null,
      pageStatus: null,
    };
  }
  const page: ConvexDocument[] = [];
  let last: Read | null = null;
  let rowsRead = 0;
  for await (const document of scanRange(homes, plan)) {
    if (state.kind === "after" && !isAfter(plan, document, state.key)) {
      continue;
    }
    rowsRead += 1;
    last = document;
    if (passesFilters(plan, document)) {
      page.push(document.json);
    }
    if (
      page.length >= pageSize ||
      (maximumRowsRead && rowsRead >= maximumRowsRead)
    ) {
      return {
        page,
        isDone: false,
        continueCursor: encodeCursor({ k: sortKey(plan, last) }),
        splitCursor: null,
        pageStatus: null,
      };
    }
  }
  return done(page);
};

/** One document by ID; any table it may be in when none is named. */
export const getDocument = async (
  homes: Homes,
  table: string | undefined,
  id: string,
  tables: () => TableDef[]
): Promise<ConvexDocument | null> => {
  const candidates = table ? [tableDef(table)] : tables();
  for (const candidate of candidates) {
    const rows = await homeOf(homes, candidate).all(
      `SELECT * FROM ${quote(candidate.codec.name)} WHERE "id" = ? LIMIT 1`,
      [id]
    );
    const [row] = rows;
    if (row) {
      return decodeRow(candidate.codec, row);
    }
  }
  return null;
};
