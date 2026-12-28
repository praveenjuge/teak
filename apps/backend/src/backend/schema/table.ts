// Table definitions for the vault's SQLite and D1 `teak-global`: each
// column's SQL name, what it holds and whether it may be NULL, and each
// table's indexes. The document codec (src/backend/documents/codec.ts)
// reads them to turn documents into rows and back, conditions
// (src/backend/vault/sqlExpr.ts) name their columns, and the migration tests
// check every migrated table against them. Migrations are hand-written SQL
// (migrations/global, migrations/vault).

export type ColumnKind = "boolean" | "json" | "number" | "string";

const TABLE = Symbol.for("teak/schema/table");

export interface Column<T = unknown, NotNull extends boolean = boolean> {
  readonly "~value"?: NotNull extends true ? T : T | null;
  readonly kind: ColumnKind;
  readonly name: string;
  readonly notNull: boolean;
  readonly primary: boolean;
  readonly table: AnyTable;
}

export class ColumnBuilder<T, NotNull extends boolean = false> {
  declare readonly "~type": T;
  declare readonly "~notNull": NotNull;
  readonly kind: ColumnKind;
  readonly name: string;
  readonly isNotNull: boolean;
  readonly isPrimary: boolean;

  constructor(
    name: string,
    kind: ColumnKind,
    isNotNull = false,
    isPrimary = false
  ) {
    this.name = name;
    this.kind = kind;
    this.isNotNull = isNotNull;
    this.isPrimary = isPrimary;
  }

  notNull(): ColumnBuilder<T, true> {
    return new ColumnBuilder(this.name, this.kind, true, this.isPrimary);
  }

  primaryKey(): ColumnBuilder<T, true> {
    return new ColumnBuilder(this.name, this.kind, true, true);
  }

  $type<U>(): ColumnBuilder<U, NotNull> {
    return new ColumnBuilder(
      this.name,
      this.kind,
      this.isNotNull,
      this.isPrimary
    );
  }
}

type Builders = Record<string, ColumnBuilder<unknown, boolean>>;

type ColumnsOf<B extends Builders> = {
  readonly [K in keyof B]: B[K] extends ColumnBuilder<infer T, infer N>
    ? Column<T, N>
    : never;
};

export interface Index {
  readonly columns: readonly Column[];
  readonly name: string;
  readonly unique: boolean;
}

interface TableConfig {
  readonly columns: Readonly<Record<string, Column>>;
  readonly indexes: readonly Index[];
  readonly name: string;
}

export type Table<B extends Builders = Builders> = ColumnsOf<B> & {
  readonly [TABLE]: TableConfig;
};

export interface AnyTable {
  readonly [TABLE]: TableConfig;
}

export type FieldOf<T extends AnyTable> = Exclude<keyof T, typeof TABLE>;

export function text<const E extends readonly string[]>(
  name: string,
  options: { enum: E }
): ColumnBuilder<E[number]>;
export function text(
  name: string,
  options: { mode: "json" }
): ColumnBuilder<unknown>;
export function text(name: string): ColumnBuilder<string>;
export function text(
  name: string,
  options?: { enum?: readonly string[]; mode?: "json" }
): ColumnBuilder<unknown> {
  return new ColumnBuilder(name, options?.mode === "json" ? "json" : "string");
}

export function integer(
  name: string,
  options?: { mode: "number" }
): ColumnBuilder<number>;
export function integer(
  name: string,
  options: { mode: "boolean" }
): ColumnBuilder<boolean>;
export function integer(
  name: string,
  options?: { mode: "boolean" | "number" }
): ColumnBuilder<number> | ColumnBuilder<boolean> {
  return options?.mode === "boolean"
    ? new ColumnBuilder<boolean>(name, "boolean")
    : new ColumnBuilder<number>(name, "number");
}

export const real = (name: string) => new ColumnBuilder<number>(name, "number");

export const jsonText = <T = unknown>(name: string) =>
  new ColumnBuilder<T>(name, "json");

const indexOn =
  (name: string, unique: boolean) =>
  (...columns: Column[]): Index => ({ name, unique, columns });

export const index = (name: string) => ({ on: indexOn(name, false) });
export const uniqueIndex = (name: string) => ({ on: indexOn(name, true) });

export const sqliteTable = <B extends Builders>(
  name: string,
  builders: B,
  indexes?: (table: ColumnsOf<B>) => Index[]
): Table<B> => {
  const columns: Record<string, Column> = {};
  const table = {} as Record<string | symbol, unknown>;
  for (const [field, builder] of Object.entries(builders)) {
    const column: Column = {
      kind: builder.kind,
      name: builder.name,
      notNull: builder.isNotNull,
      primary: builder.isPrimary,
      table: table as unknown as AnyTable,
    };
    columns[field] = column;
    table[field] = column;
  }
  const config: TableConfig = {
    name,
    columns,
    indexes: indexes ? indexes(columns as ColumnsOf<B>) : [],
  };
  table[TABLE] = config;
  return table as Table<B>;
};

export const isTable = (value: unknown): value is AnyTable =>
  typeof value === "object" && value !== null && TABLE in value;

export const tableConfig = (table: AnyTable): TableConfig => table[TABLE];

export const tableName = (table: AnyTable): string => table[TABLE].name;
