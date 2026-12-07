import {
  type DehydratedState,
  dehydrate,
  hydrate,
  type QueryClient,
  type QueryFunctionContext,
} from "@tanstack/react-query";
import type { V1Result } from "@teak/shared/publicApiOperations";
import { fromWireJson, toWireJson, type Value } from "@teak/shared/wireValue";
import { fetchKey, requestOf } from "./appQueries";
import { makeQueryClient } from "./appQueryClient";
import {
  type FirstLoadQuery,
  firstLoadQueries,
  readsPages,
} from "./firstLoadQueries";
import { folderIdForPath } from "./folders";
import { folderQueries } from "./queries/folders";

// The page waits this long at most for its first queries; whatever hasn't
// answered by then loads in the browser as before.
export const FIRST_LOAD_SEED_BUDGET_MS = 600;

/**
 * A page load's first answers: the server's cache, dehydrated as JSON with
 * each answer in the app API's wire form.
 */
export type FirstLoadSeeds = string;

/**
 * Runs the queries the page at `href` shows first with the visitor's access
 * token, so the server can render real content in the first paint. The token
 * stays on the server: only the answers go to the page, dehydrated in the
 * app API's wire form.
 */
export async function fetchFirstLoadSeeds(
  href: string,
  token: string,
  budgetMs = FIRST_LOAD_SEED_BUDGET_MS
): Promise<FirstLoadSeeds> {
  const url = new URL(href);
  const client = makeQueryClient();
  // Read once each: the manual folder's second pass asks for most again.
  const once = {
    queryFn: ({ queryKey, pageParam }: QueryFunctionContext) =>
      fetchKey(queryKey, pageParam, token),
    staleTime: Number.POSITIVE_INFINITY,
  };
  const seed = (query: FirstLoadQuery): Promise<void> => {
    // A date filter's range comes from the clock in the visitor's time zone,
    // which only the browser knows, so it asks for other args.
    const { query: input } = requestOf(query.queryKey).args as {
      query?: { savedFrom?: unknown; savedTo?: unknown };
    };
    if (input?.savedFrom !== undefined || input?.savedTo !== undefined) {
      return Promise.resolve();
    }
    // A failed read is left out: the browser runs it live instead.
    return readsPages(query)
      ? client.prefetchInfiniteQuery({ ...query, ...once } as never)
      : client.prefetchQuery({ ...query, ...once } as never);
  };
  const pending = firstLoadQueries(url).map(seed);
  if (folderIdForPath(url.pathname)) {
    // A manual folder's cards are known only once the folders say its kind.
    pending.push(
      client
        .fetchQuery({ ...folderQueries.list(), ...once } as never)
        .then(async (answer) => {
          const { items } = answer as V1Result<"listFolders">;
          await Promise.all(
            firstLoadQueries(url, { folders: items }).map(seed)
          );
        })
        .catch(() => undefined)
    );
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(pending),
    new Promise((resolve) => {
      timer = setTimeout(resolve, budgetMs);
    }),
  ]);
  clearTimeout(timer);
  return JSON.stringify(
    dehydrate(client, {
      serializeData: (data) => toWireJson(data as Value),
    })
  );
}

/**
 * Puts a page load's first answers into the browser's cache before the page
 * hydrates, so its first render matches the server's. Each is stale at once,
 * so the screen reads it again as it mounts.
 */
export const hydrateFirstLoadSeeds = (
  client: QueryClient,
  seeds: FirstLoadSeeds
) =>
  hydrate(client, JSON.parse(seeds) as DehydratedState, {
    defaultOptions: { deserializeData: fromWireJson },
  });
