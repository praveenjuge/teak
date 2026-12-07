import type { QueryClient } from "@tanstack/react-query";
import {
  type FirstLoadQuery,
  firstLoadQueries,
  readsPages,
} from "./firstLoadQueries";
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

/** Starts one query (or a paginated one's first page) in the cache. */
const prefetch = (client: QueryClient) => (query: FirstLoadQuery) => {
  if (isServer() && readsDates(query)) {
    return Promise.resolve();
  }
  return readsPages(query)
    ? client.prefetchInfiniteQuery({
        ...query,
        staleTime: PREFETCH_FRESH_MS,
      } as never)
    : client.prefetchQuery({ ...query, staleTime: PREFETCH_FRESH_MS } as never);
};

/** Starts a page's first queries (`firstLoadQueries`) in `client`. */
export async function prefetchPageQueries(
  client: QueryClient,
  url: Pick<URL, "pathname" | "searchParams">
): Promise<void> {
  const folders = client.getQueryData(folderQueries.list().queryKey)?.items;
  const started = firstLoadQueries(url, { folders }).map(prefetch(client));
  if (!folderIdForPath(url.pathname) || folders) {
    await Promise.all(started);
    return;
  }
  // A manual folder's cards are known only once the folders say its kind.
  const loaded = await client
    .ensureQueryData(folderQueries.list())
    .then(({ items }) => items)
    .catch(() => undefined);
  // The queries already started are fresh, so prefetching them again is a
  // no-op.
  await Promise.all([
    ...started,
    ...firstLoadQueries(url, { folders: loaded }).map(prefetch(client)),
  ]);
}

/**
 * A signed-in page's loader: it starts the page's first queries. The router
 * runs it when someone heads for a link (`defaultPreload: "intent"`) and as
 * they navigate, so the page's data is already on its way. On a page load
 * the server waits for them (within `FIRST_LOAD_BUDGET_MS`), and the router's
 * query integration (`router.tsx`) hands the answers to the browser, so the
 * first paint shows real content.
 */
export async function loadPageQueries({
  context: { queryClient },
  location,
}: {
  context: { queryClient: QueryClient };
  location: { pathname: string; searchStr: string };
}): Promise<void> {
  const started = prefetchPageQueries(queryClient, {
    pathname: location.pathname,
    searchParams: new URLSearchParams(location.searchStr),
  }).catch(() => undefined);
  if (!isServer()) {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    started,
    new Promise((resolve) => {
      timer = setTimeout(resolve, FIRST_LOAD_BUDGET_MS);
    }),
  ]);
  clearTimeout(timer);
  // The page renders those reads as loading. An answer that came later would
  // still stream to the browser and fill its cache before React hydrates, so
  // the first render there wouldn't match the server's HTML (React #418).
  await queryClient.cancelQueries({
    predicate: (query) => query.state.status === "pending",
  });
}
