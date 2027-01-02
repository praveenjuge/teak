import { Effect } from "effect";
import type { QueryKey } from "../appStore/store";
import type { ClientCard } from "../cardTypes";
import type { LibraryQuery } from "../librarySearch";

// The seam between the app store and the local card library
// (`./library.ts`, loaded on its own once someone is signed in). The store
// asks here before it reads a library page from the server; while no copy
// is ready, every answer is "ask the server", as before the copy existed.

export const DATABASE_PREFIX = "teak-library-";

export interface LocalPageParam {
  readonly cursor: string | null;
  readonly numItems: number;
}

/** Cards as they are now, by id: `null` for one deleted for good. */
export type BroughtCards = ReadonlyMap<string, ClientCard | null>;

export interface LocalLibrary {
  /** Whether the copy answers this read whole, so it, not the server, reads it again after a change. */
  readonly answers: (query: LibraryQuery) => boolean;
  /**
   * Something changed on the server (the live socket): take the cards that
   * came along, or read the changes when some of them didn't.
   */
  readonly changed: (brought?: BroughtCards) => void;
  /** Reads what changed on the server by now. */
  readonly caughtUp: Effect.Effect<void, unknown>;
  /** The copy's matches for a search with words, shown while the server's load. */
  readonly matches: (query: LibraryQuery) => readonly ClientCard[] | undefined;
  /** A page from the copy, or undefined when the server must answer. */
  readonly page: (
    query: LibraryQuery,
    param: LocalPageParam
  ) => Effect.Effect<unknown, unknown> | undefined;
}

let current: LocalLibrary | undefined;

/** Puts a ready copy in front of the server; the returned function removes it. */
export const setLocalLibrary = (library: LocalLibrary) => {
  current = library;
  return () => {
    if (current === library) {
      current = undefined;
    }
  };
};

export const localLibrary = (): LocalLibrary | undefined => current;

const LIBRARY_READ = "listLibraryCards";

const queryOf = (queryKey: QueryKey): LibraryQuery | undefined =>
  queryKey[0] === "app" && queryKey[1] === LIBRARY_READ
    ? ((queryKey[2] as { query?: LibraryQuery } | undefined)?.query ?? {})
    : undefined;

/** A library read the copy answers whole. */
export const readsLocally = (queryKey: QueryKey): boolean => {
  const query = queryOf(queryKey);
  return query !== undefined && current?.answers(query) === true;
};

/** The copy's page for a library read, or undefined to ask the server. */
export const localPage = (
  queryKey: QueryKey,
  param: LocalPageParam
): Effect.Effect<unknown, unknown> | undefined => {
  const query = queryOf(queryKey);
  return query === undefined ? undefined : current?.page(query, param);
};

/** The copy's matches for a library read with words, while it loads. */
export const localMatches = (
  queryKey: QueryKey
): readonly ClientCard[] | undefined => {
  const query = queryOf(queryKey);
  return query === undefined ? undefined : current?.matches(query);
};

/** Tells the copy that the server changed something, and what, if known. */
export const localLibraryChanged = (brought?: BroughtCards) =>
  current?.changed(brought);

/** Waits until the copy, if there is one, has what changed by now. */
export const localLibraryCaughtUp: Effect.Effect<void, unknown> =
  Effect.suspend(() => current?.caughtUp ?? Effect.void);

/** Deletes every local card library in this browser (sign-out). */
export const deleteLocalLibraries: Effect.Effect<void> = Effect.suspend(() =>
  typeof indexedDB === "undefined" || !indexedDB.databases
    ? Effect.void
    : Effect.tryPromise(() => indexedDB.databases()).pipe(
        Effect.map((databases) =>
          databases.flatMap(({ name }) =>
            name?.startsWith(DATABASE_PREFIX)
              ? [indexedDB.deleteDatabase(name)]
              : []
          )
        ),
        Effect.ignore
      )
);
