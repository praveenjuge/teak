import * as Statement from "effect/sql/Statement";
import { type Column, isTable, tableName } from "../schema/table";

// SQL conditions and orderings as Effect SQL fragments, for queries whose
// parts are built apart from the statement that runs them (search ranges,
// cursors, list filters). A column renders as its qualified name, a value
// as a bound parameter, and a boolean as 1 or 0, as SQLite stores flags.
// Fragments go into any vault statement: sql`SELECT … WHERE ${where}`.

export type Fragment = Statement.Fragment;

const isColumn = (value: unknown): value is Column =>
  typeof value === "object" &&
  value !== null &&
  !Statement.isFragment(value) &&
  typeof (value as { name?: unknown }).name === "string" &&
  isTable((value as { table?: unknown }).table);

export const columnName = (column: Column): string =>
  `${tableName(column.table)}.${column.name}`;

const segmentsOf = (value: unknown): readonly Statement.Segment[] => {
  if (Statement.isFragment(value)) {
    return value.segments;
  }
  if (isTable(value)) {
    return [Statement.identifier(tableName(value))];
  }
  if (isColumn(value)) {
    return [Statement.identifier(columnName(value))];
  }
  if (typeof value === "boolean") {
    return [Statement.literal(value ? "1" : "0")];
  }
  return [Statement.parameter(value)];
};

export const sql = (
  strings: TemplateStringsArray,
  ...args: readonly unknown[]
): Fragment => {
  const segments: Statement.Segment[] = [];
  for (const [index, text] of strings.entries()) {
    if (text.length > 0) {
      segments.push(Statement.literal(text));
    }
    if (index < args.length) {
      segments.push(...segmentsOf(args[index]));
    }
  }
  return Statement.fragment(segments);
};

export const raw = (text: string): Fragment =>
  Statement.fragment([Statement.literal(text)]);

export const empty: Fragment = Statement.fragment([]);

type Clause = Fragment | undefined;

const joined = (
  clauses: readonly Clause[],
  separator: string
): Fragment | undefined => {
  const present = clauses.filter(
    (clause): clause is Fragment => clause !== undefined
  );
  if (present.length === 0) {
    return undefined;
  }
  if (present.length === 1) {
    return present[0];
  }
  const segments: Statement.Segment[] = [Statement.literal("(")];
  for (const [index, clause] of present.entries()) {
    if (index > 0) {
      segments.push(Statement.literal(separator));
    }
    segments.push(...clause.segments);
  }
  segments.push(Statement.literal(")"));
  return Statement.fragment(segments);
};

export const and = (...clauses: readonly Clause[]): Fragment | undefined =>
  joined(clauses, " AND ");

export const or = (...clauses: readonly Clause[]): Fragment | undefined =>
  joined(clauses, " OR ");

export const not = (clause: Fragment): Fragment => sql`NOT (${clause})`;

export const eq = (column: Column, value: unknown): Fragment =>
  sql`${column} = ${value}`;
export const ne = (column: Column, value: unknown): Fragment =>
  sql`${column} <> ${value}`;
export const gt = (column: Column, value: unknown): Fragment =>
  sql`${column} > ${value}`;
export const gte = (column: Column, value: unknown): Fragment =>
  sql`${column} >= ${value}`;
export const lt = (column: Column, value: unknown): Fragment =>
  sql`${column} < ${value}`;
export const lte = (column: Column, value: unknown): Fragment =>
  sql`${column} <= ${value}`;
export const isNull = (column: Column): Fragment => sql`${column} IS NULL`;
export const isNotNull = (column: Column): Fragment =>
  sql`${column} IS NOT NULL`;

export const inArray = (
  column: Column,
  values: readonly unknown[]
): Fragment =>
  values.length === 0
    ? sql`0`
    : Statement.fragment([
        Statement.identifier(columnName(column)),
        Statement.literal(" IN "),
        Statement.arrayHelper(values),
      ]);

export const asc = (column: Column | Fragment): Fragment => sql`${column}`;
export const desc = (column: Column | Fragment): Fragment =>
  sql`${column} DESC`;

export const whereClause = (clause: Clause): Fragment =>
  clause ? sql`WHERE ${clause}` : empty;

export const orderBy = (...orderings: readonly Fragment[]): Fragment => {
  const segments: Statement.Segment[] = [Statement.literal("ORDER BY ")];
  for (const [index, ordering] of orderings.entries()) {
    if (index > 0) {
      segments.push(Statement.literal(", "));
    }
    segments.push(...ordering.segments);
  }
  return Statement.fragment(segments);
};
