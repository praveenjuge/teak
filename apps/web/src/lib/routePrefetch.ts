import { api } from "@teak/convex";
import { getFunctionName } from "convex/server";
import {
  appPagesKey,
  appQueryKey,
  getQueryClient,
  nextPageParam,
  type PageParam,
  type PageResult,
  readAppFunction,
} from "./appQueryClient";
import { type FirstLoadQuery, firstLoadQueries } from "./firstLoadQueries";
import { type FolderSummary, folderIdForPath } from "./folders";

// A prefetch skips a query it read this recently: hovering a link, then
// following it, runs the loader twice.
const PREFETCH_FRESH_MS = 5000;

/** Starts one query (or a paginated one's first page) in the shared cache. */
function prefetch({ query, args }: FirstLoadQuery): Promise<void> {
  const client = getQueryClient();
  const name = getFunctionName(query);
  const { paginationOpts, ...rest } = args as Record<string, unknown> & {
    paginationOpts?: PageParam;
  };
  if (paginationOpts) {
    const key = appPagesKey(name, rest);
    return client
      .prefetchInfiniteQuery({
        queryKey: key,
        queryFn: ({ pageParam }) =>
          readAppFunction<PageResult>(client, key, name, {
            ...rest,
            paginationOpts: pageParam,
          }),
        initialPageParam: {
          cursor: null,
          numItems: paginationOpts.numItems,
        } as PageParam,
        getNextPageParam: nextPageParam(paginationOpts.numItems),
        staleTime: PREFETCH_FRESH_MS,
      })
      .catch(() => undefined);
  }
  const key = appQueryKey(name, args);
  return client
    .prefetchQuery({
      queryKey: key,
      queryFn: () => readAppFunction(client, key, name, args),
      staleTime: PREFETCH_FRESH_MS,
    })
    .catch(() => undefined);
}

const LIST_FOLDERS = getFunctionName(api.folders.listFolders);

/** Starts a page's first queries in the shared cache, before it renders. */
export function prefetchFirstQueries(url: URL): Promise<void> {
  const queries = firstLoadQueries(url, { folders: loadedFolders() });
  const started = queries.map(prefetch);
  const foldersAt = queries.findIndex(
    ({ query }) => getFunctionName(query) === LIST_FOLDERS
  );
  if (!folderIdForPath(url.pathname) || loadedFolders().length > 0) {
    return Promise.all(started).then(() => undefined);
  }
  // A manual folder's cards are known only once the folders say its kind,
  // as the server's seeds wait for them too.
  const known = new Set(queries.map(firstLoadKey));
  const afterFolders = (started[foldersAt] ?? Promise.resolve()).then(() =>
    Promise.all(
      firstLoadQueries(url, { folders: loadedFolders() })
        .filter((next) => !known.has(firstLoadKey(next)))
        .map(prefetch)
    )
  );
  return Promise.all([...started, afterFolders]).then(() => undefined);
}

const firstLoadKey = ({ query, args }: FirstLoadQuery) =>
  JSON.stringify([getFunctionName(query), args]);

function loadedFolders(): readonly Pick<FolderSummary, "_id" | "kind">[] {
  return (
    getQueryClient().getQueryData<FolderSummary[]>(
      appQueryKey(getFunctionName(api.folders.listFolders), {})
    ) ?? []
  );
}

// The page's own queries start as this module loads, before React renders.
if (typeof window !== "undefined") {
  void prefetchFirstQueries(new URL(window.location.href));
}

/** Starts the queries a page loads first, before it renders. */
export function prewarmRouteQueries(href: string) {
  const url = new URL(href, window.location.href);
  if (url.origin === window.location.origin) {
    void prefetchFirstQueries(url);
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
