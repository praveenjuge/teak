import type { QueryClient } from "@tanstack/react-query";
import { getQueryClient } from "./appQueryClient";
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

/** Starts one query (or a paginated one's first page) in the shared cache. */
const prefetch = (client: QueryClient) => (query: FirstLoadQuery) =>
  readsPages(query)
    ? client.prefetchInfiniteQuery({
        ...query,
        staleTime: PREFETCH_FRESH_MS,
      } as never)
    : client.prefetchQuery({ ...query, staleTime: PREFETCH_FRESH_MS } as never);

/** Starts a page's first queries in the shared cache, before it renders. */
export async function prefetchFirstQueries(url: URL): Promise<void> {
  const client = getQueryClient();
  const folders = client.getQueryData(folderQueries.list().queryKey)?.items;
  const queries = firstLoadQueries(url, { folders });
  const started = queries.map(prefetch(client));
  if (!folderIdForPath(url.pathname) || folders) {
    await Promise.all(started);
    return;
  }
  // A manual folder's cards are known only once the folders say its kind,
  // as the server's seeds wait for them too.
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

// The page's own queries start as this module loads, before React renders.
if (typeof window !== "undefined") {
  prefetchFirstQueries(new URL(window.location.href)).catch(() => undefined);
}

/** Starts the queries a page loads first, before it renders. */
export function prewarmRouteQueries(href: string) {
  const url = new URL(href, window.location.href);
  if (url.origin === window.location.origin) {
    prefetchFirstQueries(url).catch(() => undefined);
  }
}

/**
 * A page route's loader. The router runs it when someone heads for a link
 * (`defaultPreload: "intent"`) and when they navigate, so the page's first
 * queries are already on their way. A page load's server render has run
 * them already (the layout's seeds).
 */
export function prewarmPageLoader({
  location,
}: {
  location: { href: string };
}) {
  if (typeof window !== "undefined") {
    prewarmRouteQueries(location.href);
  }
}
