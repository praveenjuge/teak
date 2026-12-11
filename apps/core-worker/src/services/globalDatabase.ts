import { drizzle } from "drizzle-orm/d1";
import { Context, Data, Effect, Layer } from "effect";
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

/** Drizzle over `GLOBAL_DB`, as `drizzle()` returns it. */
export type GlobalDrizzle = GlobalDb & { $client: D1Database };

export interface GlobalDatabaseShape {
  /** The raw binding, for SQL Drizzle has no table for (`d1_migrations`). */
  readonly d1: D1Database;
  /** Drizzle over `GLOBAL_DB`, for code that isn't on Effect yet. */
  readonly db: GlobalDrizzle;
  /** `run` against the database, failing with `GlobalDatabaseFailed`. */
  readonly query: <T>(
    run: (db: GlobalDb, d1: D1Database) => PromiseLike<T> | T
  ) => Effect.Effect<T, GlobalDatabaseFailed>;
}

/** The cross-account D1 database, `GLOBAL_DB`, through Drizzle. */
export class GlobalDatabase extends Context.Service<
  GlobalDatabase,
  GlobalDatabaseShape
>()("teak/GlobalDatabase") {
  static readonly make = (d1: D1Database): GlobalDatabaseShape => {
    const db = drizzle(d1, { schema: globalSchema });
    return {
      db,
      d1,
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
