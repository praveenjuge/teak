import { Cause, Effect, type Exit, References, Result } from "effect";
import type { Fragment, Statement } from "effect/sql/Statement";
import type { Row } from "../documents/codec";
import type { VaultDb } from "../reads/context";
import { documentsOfRows, tableNameOf } from "../reads/documents";
import type { AnyTable } from "../schema/table";
import type { VaultDoc } from "../writes/store";

// Vault queries on Effect SQL. A Durable Object's SQLite answers in place, so
// none of these waits, and a write runs them all inside one transaction
// (`writes/transaction.ts`). A failed statement is a bug, not an answer: it's
// a defect, its `SqlError`.

/** A statement run on the vault, without a span of its own. */
export const vaultRun = <A, E>(
  statement: Effect.Effect<A, E>
): Effect.Effect<A> =>
  statement.pipe(
    Effect.provideService(References.TracerEnabled, false),
    Effect.orDie
  );

export const vaultRows = <A extends object = Row>(
  statement: Statement<A>
): Effect.Effect<readonly A[]> => vaultRun(statement);

export const vaultQuery = <A extends object = Row>(
  vault: Pick<VaultDb, "sql">,
  query: Fragment
): Effect.Effect<readonly A[]> => {
  const { sql } = vault;
  return vaultRows(sql<A>`${query}`);
};

export const vaultExec = (
  vault: Pick<VaultDb, "sql">,
  statement: Fragment
): Effect.Effect<void> => Effect.asVoid(vaultQuery(vault, statement));

export const vaultRow = <A extends object = Row>(
  statement: Statement<A>
): Effect.Effect<A | undefined> =>
  Effect.map(vaultRows(statement), (rows) => rows[0]);

export const vaultDocuments = <D extends VaultDoc>(
  vault: Pick<VaultDb, "sql">,
  table: AnyTable,
  rest?: Fragment
): Effect.Effect<D[]> => {
  const { sql } = vault;
  return Effect.map(
    vaultRows<Row>(
      sql<Row>`SELECT * FROM ${sql(tableNameOf(table))} ${rest ?? sql``}`
    ),
    (rows) => documentsOfRows<D>(table, rows)
  );
};

export const vaultDocument = <D extends VaultDoc>(
  vault: Pick<VaultDb, "sql">,
  table: AnyTable,
  rest?: Fragment
): Effect.Effect<D | null> =>
  Effect.map(
    vaultDocuments<D>(vault, table, rest),
    (found) => found[0] ?? null
  );

export const vaultDocumentById = <D extends VaultDoc>(
  vault: Pick<VaultDb, "sql">,
  table: AnyTable,
  id: string
): Effect.Effect<D | null> => {
  const { sql } = vault;
  return vaultDocument<D>(vault, table, sql`WHERE id = ${id} LIMIT 1`);
};

/**
 * What `work` answered, or what stopped it: a refusal, or the bug behind a
 * defect. For work that goes on when a part of it can't, a bulk write's card
 * or a task.
 */
export const outcomeOf = <A, E, R>(
  work: Effect.Effect<A, E, R>
): Effect.Effect<Result.Result<A, unknown>, never, R> =>
  Effect.map(Effect.exit(work), (exit: Exit.Exit<A, E>) =>
    exit._tag === "Success"
      ? Result.succeed(exit.value)
      : Result.fail(Cause.squash(exit.cause))
  );
