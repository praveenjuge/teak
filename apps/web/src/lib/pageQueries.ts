import { Effect, Fiber } from "effect";
import { timed } from "@/server/serverTiming";
import { type AppStore, type DehydratedEntry, hashKey } from "./appStore";
import { type FirstLoadQuery, firstLoadQueries } from "./firstLoadQueries";
import { folderQueries } from "./queries/folders";

// A server render waits this long at most for the page's first queries;
// whatever hasn't answered by then loads in the browser.
export const FIRST_LOAD_BUDGET_MS = 600;

const isServer = () => typeof window === "undefined";

// A date filter's range comes from the clock in the visitor's time zone,
// which only the browser knows, so the server leaves those reads to it.
const readsDates = ({ queryKey }: FirstLoadQuery): boolean => {
  const input = (queryKey[2] ?? {}) as {
    query?: { savedFrom?: unknown; savedTo?: unknown };
  };
  return (
    input.query?.savedFrom !== undefined || input.query?.savedTo !== undefined
  );
};

const prefetch = (client: AppStore) => (query: FirstLoadQuery) =>
  isServer() && readsDates(query)
    ? Effect.void
    : client.prefetch(query as never);

const all = (reads: readonly Effect.Effect<void>[]) =>
  Effect.all(reads, { concurrency: "unbounded", discard: true });

export const prefetchPageQueries = (
  client: AppStore,
  url: Pick<URL, "pathname" | "searchParams">
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const folders = client.getQueryData(folderQueries.list().queryKey)?.items;
    return all(
      firstLoadQueries(url, { folders, server: isServer() }).map(
        prefetch(client)
      )
    );
  });

/**
 * A signed-in page's loader: it starts the page's first queries. The router
 * runs it when someone heads for a link (`defaultPreload: "intent"`) and as
 * they navigate, so the page's data is already on its way. On a page load
 * the server waits for them (within `FIRST_LOAD_BUDGET_MS`), and the router's
 * query integration (`router.tsx`) hands the answers to the browser, so the
 * first paint shows real content.
 */
export const pageQueriesLoad = (
  store: AppStore,
  location: { pathname: string; searchStr: string }
): Effect.Effect<void> => {
  const started = prefetchPageQueries(store, {
    pathname: location.pathname,
    searchParams: new URLSearchParams(location.searchStr),
  });
  if (!isServer()) {
    return Effect.asVoid(Effect.forkDetach(started));
  }
  return Effect.gen(function* () {
    const reads = yield* Effect.forkDetach(started);
    yield* Effect.timeoutOrElse(Fiber.join(reads), {
      duration: FIRST_LOAD_BUDGET_MS,
      orElse: () => Effect.void,
    }).pipe(timed("data"));
    // The page renders those reads as loading. An answer that came later
    // would still stream to the browser and fill its cache before React
    // hydrates, so the first render there wouldn't match the server's HTML
    // (React #418).
    yield* store.cancelQueries({
      predicate: (query) => query.state.status === "pending",
    });
  });
};

export const loadPageQueries = ({
  context: { store },
  location,
}: {
  context: { store: AppStore };
  location: { pathname: string; searchStr: string };
}): Promise<void> => Effect.runPromise(pageQueriesLoad(store, location));

/**
 * How long a streamed library page waits on the server for its cards. Past
 * this the page streams them as loading and the browser reads them itself.
 */
export const SCREEN_STREAM_LIMIT_MS = 8000;

/**
 * What a library page's loader answers. On a page load `screen` is the
 * library screen's first reads, which the server streams to the browser
 * once they answer (`StreamedLibraryPage`); a navigation in the browser
 * answers no `screen`.
 */
export interface PageLoad {
  readonly screen?: Promise<readonly DehydratedEntry[]>;
}

// The reads the app shell itself renders (the account in the sidebar, and
// the folder list where the page reads it), which the page's HTML waits for.
// The rest belong to the library screen, which streams in after them.
const shellQuery = ({ queryKey }: FirstLoadQuery): boolean =>
  queryKey[1] === "getMe" || queryKey[1] === "listFolders";

const keysOf = (queries: readonly FirstLoadQuery[]) =>
  new Set(queries.map(({ queryKey }) => hashKey(queryKey)));

// Waits for `reads` up to `limit`, then stops whichever of `keys` still
// read: the HTML shows those as loading, and the browser reads them again.
const settle = (
  store: AppStore,
  reads: Fiber.Fiber<void>,
  keys: ReadonlySet<string>,
  limit: number
) =>
  Effect.timeoutOrElse(Fiber.join(reads), {
    duration: limit,
    orElse: () => Effect.void,
  }).pipe(
    Effect.andThen(
      store.cancelQueries({
        predicate: (query) =>
          query.state.status === "pending" && keys.has(hashKey(query.queryKey)),
      })
    )
  );

/**
 * A library page's loader with a streamed screen. On the server the page's
 * HTML waits only for the shell's reads (within `FIRST_LOAD_BUDGET_MS`); the
 * library screen's reads (its cards, pins and folder) keep going, and
 * `screen` hands their answers to the browser when they land, so the
 * sidebar and a skeleton paint at once and a slow or cold backend no longer
 * holds up the whole page. In the browser it is `pageQueriesLoad`.
 */
export const streamedPageLoad = (
  store: AppStore,
  location: { pathname: string; searchStr: string }
): Effect.Effect<PageLoad> => {
  if (!isServer()) {
    return Effect.as(pageQueriesLoad(store, location), {});
  }
  return Effect.gen(function* () {
    const queries = firstLoadQueries(
      {
        pathname: location.pathname,
        searchParams: new URLSearchParams(location.searchStr),
      },
      {
        folders: store.getQueryData(folderQueries.list().queryKey)?.items,
        server: true,
      }
    );
    const shell = queries.filter(shellQuery);
    const screen = queries.filter((query) => !shellQuery(query));
    const screenReads = yield* Effect.forkDetach(
      all(screen.map(prefetch(store)))
    );
    const shellReads = yield* Effect.forkDetach(
      all(shell.map(prefetch(store)))
    );
    yield* settle(store, shellReads, keysOf(shell), FIRST_LOAD_BUDGET_MS).pipe(
      timed("data")
    );
    const screenKeys = keysOf(screen);
    const answers = settle(
      store,
      screenReads,
      screenKeys,
      SCREEN_STREAM_LIMIT_MS
    ).pipe(
      Effect.map(() =>
        store
          .dehydrate()
          .filter(({ queryKey }) => screenKeys.has(hashKey(queryKey)))
      )
    );
    const context = yield* Effect.context<never>();
    return { screen: Effect.runPromiseWith(context)(answers) };
  });
};

export const loadStreamedPageQueries = ({
  context: { store },
  location,
}: {
  context: { store: AppStore };
  location: { pathname: string; searchStr: string };
}): Promise<PageLoad> => Effect.runPromise(streamedPageLoad(store, location));
