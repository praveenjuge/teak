import { D1Client } from "@effect/sql-d1";
import { Context, Data, Effect, Layer, type Schema, Scope } from "effect";
import { Reactivity } from "effect/reactivity";
import type { SqlError } from "effect/sql";
import type { GlobalDb } from "../backend/reads/context";

/** A D1 query on the global database failed. */
export class GlobalDatabaseFailed extends Data.TaggedError(
  "GlobalDatabaseFailed"
)<{ cause: unknown }> {}

/**
 * A SQL failure on the global database, or a row that doesn't decode, as
 * `GlobalDatabaseFailed`.
 */
export const asGlobalFailure = <A, R>(
  effect: Effect.Effect<A, SqlError.SqlError | Schema.SchemaError, R>
): Effect.Effect<A, GlobalDatabaseFailed, R> =>
  Effect.mapError(effect, (cause) => new GlobalDatabaseFailed({ cause }));

/**
 * Effect SQL over a D1 binding. Rows keep their SQL column names, as the
 * document codec (backend/documents/codec.ts) reads them.
 */
export const globalSqlClient = (d1: D1Database): D1Client.D1Client =>
  Effect.runSync(
    D1Client.make({ db: d1 }).pipe(
      Effect.provide(Reactivity.layer),
      // Nothing in the client needs closing: it lives as long as the binding.
      Scope.provide(Scope.makeUnsafe())
    )
  );

/** `GlobalDb` over a D1 binding. */
export const globalHandle = (d1: D1Database): GlobalDb => ({
  sql: globalSqlClient(d1),
});

export interface GlobalDatabaseShape {
  /** The raw binding, for code that speaks D1 itself (the document store). */
  readonly d1: D1Database;
  /** The handle the backend's functions take (`GlobalDb`). */
  readonly db: GlobalDb;
  /** Effect SQL over `GLOBAL_DB` (`globalSqlClient`). */
  readonly sql: D1Client.D1Client;
}

/** The cross-account D1 database, `GLOBAL_DB`, through Effect SQL. */
export class GlobalDatabase extends Context.Service<
  GlobalDatabase,
  GlobalDatabaseShape
>()("teak/GlobalDatabase") {
  static readonly make = (d1: D1Database): GlobalDatabaseShape => {
    const db = globalHandle(d1);
    return { db, d1, sql: db.sql };
  };

  /** Built per request, from that request's `env.GLOBAL_DB`. */
  static readonly layer = (d1: D1Database) =>
    Layer.succeed(GlobalDatabase, GlobalDatabase.make(d1));
}
