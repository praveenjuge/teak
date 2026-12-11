import { Effect, Fiber } from "effect";
import type { AppStore } from "./appStore";
import { type FirstLoadQuery, firstLoadQueries } from "./firstLoadQueries";
import { folderIdForPath } from "./folders";
import { folderQueries } from "./queries/folders";

// A prefetch skips a query it read this recently: hovering a link, then
// following it, runs the loader twice.
const PREFETCH_FRESH_MS = 5000;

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

/** Reads one query (or a paginated one's first page) in the store. */
const prefetch = (client: AppStore) => (query: FirstLoadQuery) =>
  isServer() && readsDates(query)
    ? Effect.void
    : // A paginated read's prefetch reads its first page.
      client.prefetch(query as never, PREFETCH_FRESH_MS);

const all = (reads: readonly Effect.Effect<void>[]) =>
  Effect.all(reads, { concurrency: "unbounded", discard: true });

/** Reads a page's first queries (`firstLoadQueries`) in `client`. */
export const prefetchPageQueries = (
  client: AppStore,
  url: Pick<URL, "pathname" | "searchParams">
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const server = isServer();
    const folders = client.getQueryData(folderQueries.list().queryKey)?.items;
    const started = firstLoadQueries(url, { folders, server }).map(
      prefetch(client)
    );
    if (!folderIdForPath(url.pathname) || folders) {
      return yield* all(started);
    }
    // A manual folder's cards are known only once the folders say its kind,
    // read alongside the queries that don't wait for it.
    const forFolder = client.ensureQueryData(folderQueries.list()).pipe(
      Effect.map(({ items }) => items),
      Effect.orElseSucceed(() => undefined),
      // The queries already started are fresh, so prefetching them again is
      // a no-op.
      Effect.flatMap((loaded) =>
        all(
          firstLoadQueries(url, { folders: loaded, server }).map(
            prefetch(client)
          )
        )
      )
    );
    yield* all([...started, forFolder]);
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
    });
    // The page renders those reads as loading. An answer that came later
    // would still stream to the browser and fill its cache before React
    // hydrates, so the first render there wouldn't match the server's HTML
    // (React #418).
    yield* store.cancelQueries({
      predicate: (query) => query.state.status === "pending",
    });
  });
};

/** `pageQueriesLoad` as the router's `loader`. */
export const loadPageQueries = ({
  context: { store },
  location,
}: {
  context: { store: AppStore };
  location: { pathname: string; searchStr: string };
}): Promise<void> => Effect.runPromise(pageQueriesLoad(store, location));
