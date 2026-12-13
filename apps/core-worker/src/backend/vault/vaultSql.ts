import { Effect } from "effect";
import type { Fragment, Statement } from "effect/sql/Statement";
import type { Row, StoredDocument } from "../documents/codec";
import type { VaultDb } from "../reads/context";
import { documentsOfRows, tableNameOf } from "../reads/documents";
import type { AnyTable } from "../schema/table";

// Vault queries on Effect SQL. A Durable Object's SQLite answers
// synchronously, so a statement runs in place (`Effect.runSync`), inside the
// caller's `transactionSync` where there is one: reads and writes keep their
// synchronous shape. A failed statement throws its `SqlError`.

export const vaultRun = <A, E>(statement: Effect.Effect<A, E>): A =>
  Effect.runSync(statement);

export const vaultRows = <A extends object = Row>(
  statement: Statement<A>
): readonly A[] => Effect.runSync(statement);

export const vaultQuery = <A extends object = Row>(
  vault: Pick<VaultDb, "sql">,
  query: Fragment
): readonly A[] => {
  const { sql } = vault;
  return vaultRows(sql<A>`${query}`);
};

export const vaultExec = (
  vault: Pick<VaultDb, "sql">,
  statement: Fragment
): void => {
  vaultQuery(vault, statement);
};

export const vaultRow = <A extends object = Row>(
  statement: Statement<A>
): A | undefined => vaultRows(statement)[0];

export const vaultDocuments = <D = StoredDocument>(
  vault: Pick<VaultDb, "sql">,
  table: AnyTable,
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

export const vaultDocument = <D = StoredDocument>(
  vault: Pick<VaultDb, "sql">,
  table: AnyTable,
  rest?: Fragment
): D | null => vaultDocuments<D>(vault, table, rest)[0] ?? null;

export const vaultDocumentById = <D = StoredDocument>(
  vault: Pick<VaultDb, "sql">,
  table: AnyTable,
  id: string
): D | null => {
  const { sql } = vault;
  return vaultDocument<D>(vault, table, sql`WHERE id = ${id} LIMIT 1`);
};
