import { Cache, Context, Duration, Effect } from "effect";
import { Reactivity } from "effect/reactivity";

// The vault's in-memory cache of ordered card lists. Sorting by title, site,
// updated or opened reads up to `ORDERED_SORT_CARD_LIMIT` cards and orders
// them in memory, so without it every page of an infinite scroll repeats
// that work. The vault keeps each ordering's card IDs here, keyed by the
// read's filters, and a later page only loads its own cards. Every write
// the vault reports (`VaultDb.changed`) invalidates the `library` key and
// drops them all, except writes to tables no list depends on.

/** Tables whose writes never change which cards a list shows, or in what order. */
const UNLISTED_TABLES: ReadonlySet<string> = new Set([
  "card_embeddings",
  "rate_limits",
  "workflow_dispatches",
]);

const LIBRARY_KEY = "library";

/** How long an ordering is kept while nothing writes. */
const ORDERED_IDS_TTL = Duration.minutes(2);

const ORDERED_IDS_CAPACITY = 16;

/** Computes one ordering, for the read that asks for it. */
class OrderedIdsLookup extends Context.Service<
  OrderedIdsLookup,
  Effect.Effect<readonly string[]>
>()("teak/backend/search/OrderedIdsLookup") {}

export interface VaultReadCache {
  /**
   * The card IDs of an ordering, from the cache or by running `compute`.
   * `key` names every argument that changes the result.
   */
  readonly orderedIds: (
    key: string,
    compute: Effect.Effect<readonly string[]>
  ) => Effect.Effect<readonly string[]>;
  /** Reports a vault write to `table`. */
  readonly written: (table: string) => void;
}

export const makeVaultReadCache = (): VaultReadCache =>
  Effect.runSync(
    Effect.gen(function* () {
      const reactivity = yield* Reactivity.make;
      const cache = yield* Cache.make<
        string,
        readonly string[],
        never,
        OrderedIdsLookup,
        "lookup"
      >({
        capacity: ORDERED_IDS_CAPACITY,
        lookup: (_key) =>
          Effect.gen(function* () {
            const compute = yield* OrderedIdsLookup;
            return yield* compute;
          }),
        requireServicesAt: "lookup",
        timeToLive: ORDERED_IDS_TTL,
      });
      reactivity.registerUnsafe([LIBRARY_KEY], () =>
        Effect.runSync(Cache.invalidateAll(cache))
      );
      return {
        orderedIds: (key, compute) =>
          Cache.get(cache, key).pipe(
            Effect.provideService(OrderedIdsLookup, compute)
          ),
        written: (table) => {
          if (!UNLISTED_TABLES.has(table)) {
            reactivity.invalidateUnsafe([LIBRARY_KEY]);
          }
        },
      };
    })
  );
