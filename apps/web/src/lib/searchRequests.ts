import { RELEVANCE_HOLD_MS } from "@teak/shared/search/relevance";
import { Effect, Fiber } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { v1Mutation } from "./appQueries";
import { APP_QUERY_ROOT } from "./appQueryClient";
import { type AppStore, appStoreAtom, mutation } from "./appStore/store";
import { type LibraryArgs, libraryQuery } from "./librarySearch";
import { runInScope } from "./scoped";

/**
 * What a search asks for beyond its own cards: matches by meaning and scores
 * for Best match. Each is an Atom per search, so every reader shares one
 * request, and a search left behind stops its own.
 */

const SEARCH_RESULTS = {
  invalidates: [[APP_QUERY_ROOT, "listLibraryCards"]],
  ordered: false,
};

/**
 * How long a search that found no words waits for its meaning matches before
 * it shows the empty state: the action gives up on the Core Worker after 5 s
 * (`GRID_SEMANTIC_TIMEOUT_MS`), so this only caps an action that never
 * answers. A cold meaning search takes about 2 s; giving up at 1.5 s showed
 * "Nothing found" before its matches landed.
 */
export const SEMANTIC_EMPTY_STATE_WAIT_MS = 6000;
export const SEMANTIC_RESULTS_LAND_MS = 500;

export type SemanticSearchOutcome =
  | "ok"
  | "skipped"
  | "rate_limited"
  | "unavailable"
  | "pending"
  | "anchor_unavailable";

export interface MeaningSearch {
  readonly isPending: boolean;
  readonly outcome: SemanticSearchOutcome | null;
}

export interface Ranking {
  readonly holding: boolean;
  readonly useRelevanceScores: boolean;
}

// Runs `request` in the browser while something shows the Atom.
const requested = <State>(
  start: (previous: State | undefined) => State,
  request: (
    store: AppStore,
    change: (next: (now: State) => State) => Effect.Effect<void>
  ) => Effect.Effect<void>
): Atom.Atom<State> =>
  Atom.readable((get) => {
    const store = get(appStoreAtom);
    const previous = get.self<State>();
    let state = start(previous._tag === "Some" ? previous.value : undefined);
    if (store && typeof window !== "undefined") {
      // Starts just after: asking changes the store, and doing that while this
      // Atom is still being made would make it again, without end.
      get.addFinalizer(
        runInScope(
          request(store, (next) =>
            Effect.sync(() => {
              state = next(state);
              get.setSelf(state);
            })
          ).pipe(Effect.forkScoped)
        )
      );
    }
    return state;
  });

const NO_MEANING: Atom.Atom<MeaningSearch> = Atom.make({
  isPending: false,
  outcome: null,
});

interface MeaningAsked {
  readonly folderId: string | undefined;
  readonly folderQuery: string | undefined;
  readonly searchQuery: string;
}

const meaningOf = Atom.family((asked: MeaningAsked) => {
  const { folderId, folderQuery, searchQuery } = asked;
  return requested<MeaningSearch>(
    // A retry keeps the last outcome until the new one lands.
    (previous) => ({ isPending: true, outcome: previous?.outcome ?? null }),
    (store, change) => {
      const settle = change((now) => ({ ...now, isPending: false }));
      const answered = mutation(
        store,
        v1Mutation("requestLibraryMeaning", SEARCH_RESULTS),
        {
          body: {
            q: searchQuery,
            ...(folderId === undefined ? {} : { folder: folderId }),
            ...(folderQuery === undefined ? {} : { folderQuery }),
          },
        }
      ).pipe(
        Effect.map(({ outcome }): SemanticSearchOutcome => outcome),
        Effect.orElseSucceed((): SemanticSearchOutcome => "unavailable")
      );
      return Effect.scoped(
        Effect.gen(function* () {
          const waiting = yield* Effect.forkScoped(
            Effect.sleep(SEMANTIC_EMPTY_STATE_WAIT_MS).pipe(
              Effect.andThen(settle)
            )
          );
          const outcome = yield* answered;
          yield* Fiber.interrupt(waiting);
          yield* change((now) => ({ ...now, outcome }));
          if (outcome === "ok") {
            yield* Effect.sleep(SEMANTIC_RESULTS_LAND_MS);
          }
          yield* settle;
        })
      );
    }
  );
});

/** A search's matches by meaning. Refresh the Atom to ask again. */
export const meaningAtom = (
  search: {
    folderId?: string;
    folderQuery?: string;
    searchQuery: string;
  } | null
): Atom.Atom<MeaningSearch> =>
  search
    ? meaningOf({
        folderId: search.folderId,
        folderQuery: search.folderQuery,
        searchQuery: search.searchQuery,
      })
    : NO_MEANING;

const NO_RANKING: Atom.Atom<Ranking> = Atom.make({
  holding: false,
  useRelevanceScores: false,
});

const rankingOf = Atom.family((args: LibraryArgs) =>
  requested<Ranking>(
    () => ({ holding: true, useRelevanceScores: false }),
    (store, change) =>
      mutation(store, v1Mutation("requestLibraryRelevance", SEARCH_RESULTS), {
        body: libraryQuery(args),
      }).pipe(
        Effect.map(({ outcome }) => outcome === "ok"),
        Effect.orElseSucceed(() => false),
        Effect.timeoutOrElse({
          duration: RELEVANCE_HOLD_MS,
          orElse: () => Effect.succeed(false),
        }),
        Effect.flatMap((useRelevanceScores) =>
          change(() => ({ holding: false, useRelevanceScores }))
        )
      )
  )
);

/**
 * Whether Best match has its scores. The list holds for them a moment, and
 * scores that land later never reorder it.
 */
export const rankingAtom = (search: LibraryArgs | null): Atom.Atom<Ranking> =>
  search ? rankingOf(search) : NO_RANKING;
