import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { Effect } from "effect";
import type { Fragment, Statement } from "effect/sql/Statement";
import type { Row, StoredDocument } from "../documents/codec";
import type { VaultDb } from "../reads/context";
import { documentsOfRows, tableNameOf } from "../reads/documents";

// Vault queries on Effect SQL. A Durable Object's SQLite answers
// synchronously, so a statement runs in place (`Effect.runSync`), inside the
// caller's `transactionSync` where there is one: reads and writes keep their
// synchronous shape. A failed statement throws its `SqlError`.

/** Runs a vault statement now and answers its result. */
export const vaultRun = <A, E>(statement: Effect.Effect<A, E>): A =>
  Effect.runSync(statement);

/** The rows a statement reads, keyed by SQL column name or alias. */
export const vaultRows = <A extends object = Row>(
  statement: Statement<A>
): readonly A[] => Effect.runSync(statement);

/** The rows a query built from fragments (vault/sqlExpr.ts) reads. */
export const vaultQuery = <A extends object = Row>(
  vault: Pick<VaultDb, "sql">,
  query: Fragment
): readonly A[] => {
  const { sql } = vault;
  return vaultRows(sql<A>`${query}`);
};

/** Runs a statement built from fragments (vault/sqlExpr.ts). */
export const vaultExec = (
  vault: Pick<VaultDb, "sql">,
  statement: Fragment
): void => {
  vaultQuery(vault, statement);
};

/** The first row a statement reads, or undefined. */
export const vaultRow = <A extends object = Row>(
  statement: Statement<A>
): A | undefined => vaultRows(statement)[0];

/**
 * The documents of `table` that `rest` picks (its WHERE, ORDER BY and LIMIT),
 * decoded with the table codec.
 */
export const vaultDocuments = <D = StoredDocument>(
  vault: Pick<VaultDb, "sql">,
  table: SQLiteTable,
  rest?: Fragment
): D[] => {
  const { sql } = vault;
  return documentsOfRows<D>(
    table,
    vaultRows<Row>(
      sql<Row>`SELECT * FROM ${sql(tableNameOf(table))} ${rest ?? sql``}`
    )
  );
};

/** The first document `rest` picks, or null. */
export const vaultDocument = <D = StoredDocument>(
  vault: Pick<VaultDb, "sql">,
  table: SQLiteTable,
  rest?: Fragment
): D | null => vaultDocuments<D>(vault, table, rest)[0] ?? null;

/** The document of `table` with this ID, or null. */
export const vaultDocumentById = <D = StoredDocument>(
  vault: Pick<VaultDb, "sql">,
  table: SQLiteTable,
  id: string
): D | null => {
  const { sql } = vault;
  return vaultDocument<D>(vault, table, sql`WHERE id = ${id} LIMIT 1`);
};
