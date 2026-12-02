import {
  hashKey,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { type FunctionReference, getFunctionName } from "convex/server";
import {
  APP_QUERY_ROOT,
  appPagesKey,
  appQueryKey,
  isPagesKey,
  type PageParam,
} from "./appQueryClient";

type Args = Record<string, unknown>;
type Pages = InfiniteData<unknown, PageParam>;
interface PageOpts {
  cursor: string | null;
  id: number;
  numItems: number;
}

const pageOptsOf = (args: Args): PageOpts | null => {
  const opts = args.paginationOpts as Partial<PageOpts> | undefined;
  return opts && typeof opts.id === "number" ? (opts as PageOpts) : null;
};

const withoutPageOpts = ({ paginationOpts: _, ...rest }: Args): Args => rest;

/**
 * The query cache as Convex's optimistic updates see it, so the card edits'
 * predictions (`lib/cardQueryOptimisticUpdates.ts`) run unchanged: each page
 * of a paginated query is one query whose `paginationOpts.id` is its index.
 * Every entry it changes is remembered, so a failed write puts it back. It
 * has Convex's `OptimisticLocalStore` methods; `asOptimisticLocalStore` hands
 * it to an update.
 */
export class QueryCacheStore {
  readonly #client: QueryClient;
  readonly #saved = new Map<string, { data: unknown; key: QueryKey }>();

  constructor(client: QueryClient) {
    this.#client = client;
  }

  getQuery(query: FunctionReference<"query">, ...rest: unknown[]) {
    const name = getFunctionName(query);
    const args = (rest[0] ?? {}) as Args;
    const page = pageOptsOf(args);
    if (!page) {
      return this.#client.getQueryData(appQueryKey(name, args));
    }
    return this.#client.getQueryData<Pages>(
      appPagesKey(name, withoutPageOpts(args))
    )?.pages[page.id];
  }

  getAllQueries(query: FunctionReference<"query">) {
    const name = getFunctionName(query);
    const entries: { args: Args; value: unknown }[] = [];
    for (const [key, data] of this.#client.getQueriesData({
      queryKey: [APP_QUERY_ROOT, name],
    })) {
      const args = key[2] as Args;
      if (!isPagesKey(key)) {
        entries.push({ args, value: data });
        continue;
      }
      const pages = data as Pages | undefined;
      for (const [id, value] of (pages?.pages ?? []).entries()) {
        const param = pages?.pageParams[id];
        entries.push({
          args: {
            ...args,
            paginationOpts: {
              cursor: param?.cursor ?? null,
              id,
              numItems: param?.numItems ?? 0,
            },
          },
          value,
        });
      }
    }
    return entries as never;
  }

  setQuery(query: FunctionReference<"query">, args: Args, value: unknown) {
    const name = getFunctionName(query);
    const page = pageOptsOf(args);
    if (!page) {
      this.#write(appQueryKey(name, args), () => value);
      return;
    }
    this.#write(appPagesKey(name, withoutPageOpts(args)), (current) => {
      const pages = current as Pages | undefined;
      if (!pages || page.id >= pages.pages.length) {
        return current;
      }
      return {
        ...pages,
        pages: pages.pages.map((old, index) =>
          index === page.id ? value : old
        ),
      };
    });
  }

  /** Puts back everything this update changed. */
  restore() {
    for (const { key, data } of this.#saved.values()) {
      this.#client.setQueryData(key, data);
    }
  }

  #write(key: QueryKey, update: (current: unknown) => unknown) {
    const hash = hashKey(key);
    const current = this.#client.getQueryData(key);
    if (!this.#saved.has(hash)) {
      this.#saved.set(hash, { data: current, key });
    }
    this.#client.setQueryData(key, update(current));
  }
}

/** The store as the type Convex's optimistic updates take. */
export const asOptimisticLocalStore = (store: QueryCacheStore) =>
  store as unknown as import("convex/browser").OptimisticLocalStore;
