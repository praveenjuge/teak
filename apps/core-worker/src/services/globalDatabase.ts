import { D1Client } from "@effect/sql-d1";
import { drizzle } from "drizzle-orm/d1";
import { Context, Data, Effect, Layer, type Schema, Scope } from "effect";
import { Reactivity } from "effect/reactivity";
import type { SqlError } from "effect/sql";
import * as globalSchema from "../backend/global/schema";
import type { GlobalDb } from "../backend/reads/context";

/** A D1 query on the global database threw or rejected. */
export class GlobalDatabaseFailed extends Data.TaggedError(
  "GlobalDatabaseFailed"
)<{ cause: unknown }> {}

/**
 * `run` against a Drizzle handle already in hand (a request's or a vault's
 * `global`), failing with `GlobalDatabaseFailed`.
 */
export const onGlobal = <T>(
  db: GlobalDb,
  run: (db: GlobalDb) => PromiseLike<T> | T
): Effect.Effect<T, GlobalDatabaseFailed> =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(() => run(db)),
    catch: (cause) => new GlobalDatabaseFailed({ cause }),
  });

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

/** `GlobalDb` over a D1 binding: Drizzle with Effect SQL as `sql`. */
export const globalHandle = (d1: D1Database): GlobalDrizzle =>
  Object.assign(drizzle(d1, { schema: globalSchema }), {
    sql: globalSqlClient(d1),
  });

/** Drizzle over `GLOBAL_DB`, as `drizzle()` returns it. */
export type GlobalDrizzle = GlobalDb & { $client: D1Database };

export interface GlobalDatabaseShape {
  /** The raw binding, for SQL Drizzle has no table for (`d1_migrations`). */
  readonly d1: D1Database;
  /** Drizzle over `GLOBAL_DB`, for code that isn't on Effect yet. */
  readonly db: GlobalDrizzle;
  readonly query: <T>(
    run: (db: GlobalDb, d1: D1Database) => PromiseLike<T> | T
  ) => Effect.Effect<T, GlobalDatabaseFailed>;
  /** `run` against the database, failing with `GlobalDatabaseFailed`. */
  /** Effect SQL over `GLOBAL_DB` (`globalSqlClient`). */
  readonly sql: D1Client.D1Client;
}

/** The cross-account D1 database, `GLOBAL_DB`, through Drizzle. */
export class GlobalDatabase extends Context.Service<
  GlobalDatabase,
  GlobalDatabaseShape
>()("teak/GlobalDatabase") {
  static readonly make = (d1: D1Database): GlobalDatabaseShape => {
    const db = globalHandle(d1);
    return {
      db,
      d1,
      sql: db.sql,
      query: (run) =>
        Effect.tryPromise({
          // Like `await run()`: a value or a synchronous throw counts too.
          try: () => Promise.resolve().then(() => run(db, d1)),
          catch: (cause) => new GlobalDatabaseFailed({ cause }),
        }).pipe(Effect.withSpan("GlobalDatabase.query")),
    };
  };

  /** Built per request, from that request's `env.GLOBAL_DB`. */
  static readonly layer = (d1: D1Database) =>
    Layer.succeed(GlobalDatabase, GlobalDatabase.make(d1));
}
