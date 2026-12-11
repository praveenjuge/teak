import * as Statement from "effect/sql/Statement";

// SQL conditions and orderings as Effect SQL fragments, for queries whose
// parts are built apart from the statement that runs them (search ranges,
// cursors, list filters). A column renders as its qualified name, a value
// as a bound parameter, and a boolean as 1 or 0, as SQLite stores flags.
// Fragments go into any vault statement: sql`SELECT … WHERE ${where}`.

export type Fragment = Statement.Fragment;

/** A table column, as the table definitions describe one. */
export interface Column {
  readonly name: string;
  readonly table: object;
}

const TABLE_NAME = Symbol.for("drizzle:Name");

const isColumn = (value: unknown): value is Column =>
  typeof value === "object" &&
  value !== null &&
  !Statement.isFragment(value) &&
  typeof (value as { name?: unknown }).name === "string" &&
  typeof (value as { table?: unknown }).table === "object";

/** The column's name, qualified by its table's. */
export const columnName = (column: Column): string => {
  const table = (column.table as Record<symbol, unknown>)[TABLE_NAME];
  return typeof table === "string" ? `${table}.${column.name}` : column.name;
};

/** A table's SQL name, for a table definition. */
const tableNameOf = (value: unknown): string | undefined => {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const name = (value as Record<symbol, unknown>)[TABLE_NAME];
  return typeof name === "string" && !("table" in value) ? name : undefined;
};

const segmentsOf = (value: unknown): readonly Statement.Segment[] => {
  if (Statement.isFragment(value)) {
    return value.segments;
  }
  const table = tableNameOf(value);
  if (table !== undefined) {
    return [Statement.identifier(table)];
  }
  if (isColumn(value)) {
    return [Statement.identifier(columnName(value))];
  }
  if (typeof value === "boolean") {
    return [Statement.literal(value ? "1" : "0")];
  }
  return [Statement.parameter(value)];
};

/**
 * A fragment: columns interpolate as identifiers, fragments inline, other
 * values as parameters.
 */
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

/** Raw SQL text, such as a table name the code chose. */
export const raw = (text: string): Fragment =>
  Statement.fragment([Statement.literal(text)]);

/** The empty fragment. */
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

/** Every clause holds; undefined clauses are left out, none is undefined. */
export const and = (...clauses: readonly Clause[]): Fragment | undefined =>
  joined(clauses, " AND ");

/** Some clause holds; undefined clauses are left out, none is undefined. */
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

/** The column is one of `values`; none matches no row. */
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

/** `WHERE clause`, or nothing for an undefined clause. */
export const whereClause = (clause: Clause): Fragment =>
  clause ? sql`WHERE ${clause}` : empty;

/** `ORDER BY` the orderings. */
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
