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
import { firstLoadQueries } from "./firstLoadQueries";
import type { FolderSummary } from "./folders";

/** Starts a page's first queries in the shared cache, before it renders. */
function prefetchFirstQueries(url: URL) {
  const client = getQueryClient();
  for (const { query, args } of firstLoadQueries(url, {
    folders: loadedFolders(),
  })) {
    const name = getFunctionName(query);
    const { paginationOpts, ...rest } = args as Record<string, unknown> & {
      paginationOpts?: PageParam;
    };
    if (paginationOpts) {
      const key = appPagesKey(name, rest);
      client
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
        })
        .catch(() => undefined);
      continue;
    }
    const key = appQueryKey(name, args);
    client
      .prefetchQuery({
        queryKey: key,
        queryFn: () => readAppFunction(client, key, name, args),
      })
      .catch(() => undefined);
  }
}

function loadedFolders(): readonly Pick<FolderSummary, "_id" | "kind">[] {
  return (
    getQueryClient().getQueryData<FolderSummary[]>(
      appQueryKey(getFunctionName(api.folders.listFolders), {})
    ) ?? []
  );
}

// The page's own queries start as this module loads, before React renders.
if (typeof window !== "undefined") {
  prefetchFirstQueries(new URL(window.location.href));
}

/** Starts the queries a page loads first, before it renders. */
export function prewarmRouteQueries(href: string) {
  const url = new URL(href, window.location.href);
  if (url.origin === window.location.origin) {
    prefetchFirstQueries(url);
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
