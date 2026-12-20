import { Effect, Fiber } from "effect";
import { timed } from "@/server/serverTiming";
import type { AppStore } from "./appStore";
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
