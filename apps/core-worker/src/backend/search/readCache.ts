import { Cache, Context, Duration, Effect } from "effect";
import { Reactivity } from "effect/reactivity";

// The vault's in-memory cache of library reads, in one Effect `Cache`:
// - Orderings. Sorting by title, site, updated or opened reads up to
//   `ORDERED_SORT_CARD_LIMIT` cards and orders them in memory, so the vault
//   keeps each ordering's card IDs, keyed by the read's filters, and a later
//   page only loads its own cards.
// - The grid's first page, the answer most app opens and refreshes ask for.
// - The library's words, which "did you mean" picks from (`spelling.ts`).
// Every write the vault reports (`VaultDb.changed`) invalidates the
// `library` key in an Effect `Reactivity`, which drops them all, except
// writes to tables no list depends on.

/** Tables whose writes never change which cards a list shows, or in what order. */
const UNLISTED_TABLES: ReadonlySet<string> = new Set([
  "card_embeddings",
  "rate_limits",
  "workflow_dispatches",
]);

const LIBRARY_KEY = "library";

/** How long a read is kept while nothing writes. */
const READ_TTL = Duration.minutes(2);

const READ_CAPACITY = 16;

/** Computes one read, for the request that asks for it. */
class ReadLookup extends Context.Service<
  ReadLookup,
  Effect.Effect<unknown, unknown>
>()("teak/backend/search/ReadLookup") {}

export interface VaultReadCache {
  /** A whole first page of the grid, from the cache or by running `compute`. */
  readonly firstPage: <A, E>(
    key: string,
    compute: Effect.Effect<A, E>
  ) => Effect.Effect<A, E>;
  /**
   * The card IDs of an ordering, from the cache or by running `compute`.
   * `key` names every argument that changes the result.
   */
  readonly orderedIds: <E>(
    key: string,
    compute: Effect.Effect<readonly string[], E>
  ) => Effect.Effect<readonly string[], E>;
  /** The library's words, from the cache or by running `compute`. */
  readonly vocabulary: <A, E>(
    compute: Effect.Effect<A, E>
  ) => Effect.Effect<A, E>;
  /** Reports a vault write to `table`. */
  readonly written: (table: string) => void;
}

export const makeVaultReadCache = (): VaultReadCache =>
  Effect.runSync(
    Effect.gen(function* () {
      const reactivity = yield* Reactivity.make;
      const cache = yield* Cache.make<
        string,
        unknown,
        unknown,
        ReadLookup,
        "lookup"
      >({
        capacity: READ_CAPACITY,
        lookup: (_key) =>
          Effect.gen(function* () {
            const compute = yield* ReadLookup;
            return yield* compute;
          }),
        requireServicesAt: "lookup",
        timeToLive: READ_TTL,
      });
      reactivity.registerUnsafe([LIBRARY_KEY], () =>
        Effect.runSync(Cache.invalidateAll(cache))
      );
      // A key's lookup always answers, or refuses, as its own `compute` does.
      const cached = <A, E>(key: string, compute: Effect.Effect<A, E>) =>
        Cache.get(cache, key).pipe(
          Effect.provideService(ReadLookup, compute),
          Effect.map((value) => value as A),
          Effect.mapError((error) => error as E)
        );
      return {
        firstPage: (key, compute) => cached(`page:${key}`, compute),
        orderedIds: (key, compute) => cached(`order:${key}`, compute),
        vocabulary: (compute) => cached("vocabulary", compute),
        written: (table) => {
          if (!UNLISTED_TABLES.has(table)) {
            reactivity.invalidateUnsafe([LIBRARY_KEY]);
          }
        },
      };
    })
  );
