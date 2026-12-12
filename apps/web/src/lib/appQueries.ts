import type { PublicApiOperationId } from "@teak/api/contract";
import type { V1Input, V1QueryParams, V1Result } from "@teak/api/operations";
import { Effect, Schema } from "effect";
import { appCall } from "./appApi";
import { APP_QUERY_ROOT, type Invalidates, writeState } from "./appQueryClient";
import {
  type AppStore,
  hashKey,
  type InfiniteData,
  infiniteQueryOptions,
  mutationOptions,
  type QueryKey,
  queryOptions,
  type SkipToken,
  skipToken,
} from "./appStore/store";
import { refusalOf, type V1Refusal } from "./v1Errors";

/**
 * Read and write options over the public API (`lib/appApi.ts`), for the
 * app store's hooks (`lib/appStore/`, on Effect Atoms). `lib/queries/` names a factory for each read;
 * this module is the one place that knows the transport, so swapping it
 * changes nothing on a screen.
 *
 * A read's key is `["app", <operation ID>, <input>]`; a list read a page at
 * a time keeps its pages under `["app", <operation ID>, <input>, "pages",
 * <page size>]`.
 */

// A route preload and the screen that follows it share one freshness window.
export const PAGE_FRESH_MS = 5000;

const queryKeyOf = <Name extends string, A>(name: Name, args: A) =>
  [APP_QUERY_ROOT, name, args] as const;

const pagesKeyOf = <Name extends string, A>(
  name: Name,
  args: A,
  numItems: number
) => [APP_QUERY_ROOT, name, args, "pages", numItems] as const;

/** One page request: the page's size and where it starts. */
export interface PageParam {
  cursor: string | null;
  numItems: number;
}

/** The input a key built here asks with. */
export const inputOf = (queryKey: QueryKey): Record<string, unknown> =>
  (queryKey as [string, string, Record<string, unknown>])[2];

/** A `/v1` refusal's body (`code`, `message` and the rest), or null. */
export const v1ErrorData = (
  error: unknown
): Readonly<Record<string, unknown>> | null => refusalOf(error)?.data ?? null;

/** A `/v1` list's input for one page: `limit`, and `cursor` after the first. */
export const v1PageInput = <Input extends { query?: object }>(
  input: Input,
  { cursor, numItems }: PageParam
): Input => ({
  ...input,
  query: { ...input.query, limit: numItems, ...(cursor ? { cursor } : {}) },
});

/** Fetches what a key built here asks for, as the signed-in person. */
export const fetchKey = (
  queryKey: QueryKey,
  pageParam?: unknown
): Effect.Effect<unknown, unknown> => {
  const [, name, input] = queryKey as [string, PublicApiOperationId, object];
  // A request takes only `params`, `query` and `body`: `retryKey` stays in
  // the key.
  const v1Input = (
    pageParam === undefined ? input : v1PageInput(input, pageParam as PageParam)
  ) as never;
  return appCall(name, v1Input);
};

/**
 * Reads one key, keeping what's cached when a write overtook the read: an
 * answer that left before a write landed may predate it, and would undo the
 * write's optimistic update until the refresh after it. A first answer (no
 * cache yet) is kept; that refresh corrects it too.
 *
 * A read never takes the query's abort signal. With it, TanStack cancels a
 * read whose last reader unmounts and puts the query back as it was when the
 * read began, dropping anything set since: a server render's answers, an
 * optimistic update. Without it, the read finishes and fills the cache.
 */
const readKey = (
  client: AppStore,
  queryKey: QueryKey,
  pageParam: unknown,
  load: Effect.Effect<unknown, unknown> = fetchKey(queryKey, pageParam)
): Effect.Effect<unknown, unknown> =>
  Effect.suspend(() => {
    const before = writeState(queryKey);
    return load.pipe(
      Effect.map((result) =>
        keptAfterWrites(client, queryKey, pageParam, before, result)
      )
    );
  });

/** `result`, unless a write overtook the read that got it (see `readKey`). */
const keptAfterWrites = (
  client: AppStore,
  queryKey: QueryKey,
  pageParam: unknown,
  before: ReturnType<typeof writeState>,
  result: unknown
) => {
  const after = writeState(queryKey);
  if (before.running === 0 && before.epoch === after.epoch) {
    return result;
  }
  const cached = client.getQueryData(queryKey);
  if (cached === undefined || pageParam === undefined) {
    return cached ?? result;
  }
  const { pageParams, pages } = cached as InfiniteData<unknown, PageParam>;
  const at = pageParams.findIndex(
    ({ cursor }) => cursor === (pageParam as PageParam).cursor
  );
  return at === -1 ? result : pages[at];
};

// A skipped read's args in its key, so it never shows another read's answer.
const SKIPPED = "skipped";

/** How long a write may take once sent. */
export const WRITE_TIMEOUT_MS = 30_000;

/** A write that took longer than `WRITE_TIMEOUT_MS`. */
export class V1WriteTimedOut extends Schema.TaggedError<V1WriteTimedOut>()(
  "V1WriteTimedOut",
  { operationId: Schema.String }
) {
  override get message() {
    return `${this.operationId} took too long to answer`;
  }
}

/** The scope every mutation shares, so they reach the server in call order. */
export const WRITES_SCOPE = { id: "app-writes" };

/** What a write predicts it will change, applied to the cache at once. */
export type OptimisticUpdate<Variables> = (
  client: AppStore,
  args: Variables
) => void;

/**
 * Applies an optimistic update and returns how to undo it: each query it
 * changed goes back, unless something changed it since (another write's
 * update or a fresh answer), which the refresh after the write corrects.
 */
const applyOptimistically = (client: AppStore, update: () => void) => {
  const root = { queryKey: [APP_QUERY_ROOT] };
  const before = new Map(
    client.getQueriesData(root).map(([key, data]) => [hashKey(key), data])
  );
  update();
  const changed = client
    .getQueriesData(root)
    .filter(([key, data]) => before.get(hashKey(key)) !== data);
  return () => {
    for (const [key, after] of changed) {
      if (client.getQueryData(key) === after) {
        client.setQueryData(key, before.get(hashKey(key)));
      }
    }
  };
};

/**
 * A `/v1` read's input as its key holds it: `retryKey` stays in the key
 * only, so a retry after an error reads afresh instead of the failed entry.
 */
export type V1KeyInput<Id extends PublicApiOperationId> = V1Input<Id> & {
  retryKey?: string;
};

const v1Read = <Id extends PublicApiOperationId, Result>(
  operationId: Id,
  input: V1KeyInput<Id> | SkipToken,
  accepts: (refusal: V1Refusal) => boolean
) =>
  queryOptions({
    queryKey: queryKeyOf(operationId, input === skipToken ? SKIPPED : input),
    queryFn:
      input === skipToken
        ? skipToken
        : ({ client, queryKey }) =>
            readKey(
              client,
              queryKey,
              undefined,
              fetchKey(queryKey).pipe(
                Effect.catchIf(
                  (error) => {
                    const refusal = refusalOf(error);
                    return refusal !== undefined && accepts(refusal);
                  },
                  () => Effect.succeed(null)
                )
              )
            ) as Effect.Effect<Result, unknown>,
  });

/** A `/v1` read, or `skipToken` to not run it. */
export const v1Query = <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1KeyInput<Id> | SkipToken = {} as V1KeyInput<Id>
) => v1Read<Id, V1Result<Id>>(operationId, input, () => false);

/**
 * `v1Query` that answers `null` instead of failing on the refusals `accepts`
 * takes, such as a signed-in person with no account yet.
 */
export const v1QueryOrNull = <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1KeyInput<Id> | SkipToken,
  accepts: (refusal: V1Refusal) => boolean
) => v1Read<Id, V1Result<Id> | null>(operationId, input, accepts);

/** A `/v1` list answered a page at a time: `items` and `pageInfo`. */
export interface V1Page<Item> {
  items: Item[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
}

/** The `/v1` operations that answer pages, read with `cursor` and `limit`. */
export type V1PageOperation = {
  [Id in PublicApiOperationId]: V1Result<Id> extends V1Page<unknown>
    ? V1QueryParams<Id> extends { cursor?: unknown }
      ? Id
      : never
    : never;
}[PublicApiOperationId];

/** A `/v1` list read a page at a time, `limit` a page. */
export const v1Pages = <Id extends V1PageOperation>(
  operationId: Id,
  input: V1KeyInput<Id> | SkipToken,
  limit: number
) =>
  infiniteQueryOptions({
    queryKey: pagesKeyOf(
      operationId,
      input === skipToken ? SKIPPED : input,
      limit
    ),
    queryFn:
      input === skipToken
        ? skipToken
        : ({ client, pageParam, queryKey }) =>
            readKey(client, queryKey, pageParam) as Effect.Effect<
              V1Result<Id>,
              unknown
            >,
    initialPageParam: { cursor: null, numItems: limit } as PageParam,
    getNextPageParam: (last: V1Result<Id>): PageParam | undefined => {
      const { pageInfo } = last as V1Page<unknown>;
      return pageInfo.hasMore && pageInfo.nextCursor
        ? { cursor: pageInfo.nextCursor, numItems: limit }
        : undefined;
    },
  });

/** Every page's items in order, for `select` on `v1Pages`. */
export const v1PageItems = <Item>(
  data: InfiniteData<V1Page<Item>, unknown>
): Item[] => data.pages.flatMap((page) => page.items);

/**
 * Sends one `/v1` write, stopped once it has taken `WRITE_TIMEOUT_MS`, as
 * every write in call order is.
 */
export const sendV1Write = <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1Input<Id>
): Effect.Effect<V1Result<Id>, unknown> =>
  appCall(operationId, input).pipe(
    Effect.timeoutOrElse({
      duration: WRITE_TIMEOUT_MS,
      orElse: () => Effect.fail(new V1WriteTimedOut({ operationId })),
    })
  );

/**
 * A write that picks its `/v1` call from what it's given, such as a card
 * edit whose field names the operation, for `useMutation`. It goes out in
 * call order with every other write (`sendV1Write` in `send`), and
 * `invalidates` and `optimistic` work as for `v1Mutation`.
 */
export const v1Write = <Variables, Result>(
  name: string,
  send: (variables: Variables) => Effect.Effect<Result, unknown>,
  {
    invalidates = "all",
    optimistic,
  }: {
    invalidates?: Invalidates;
    optimistic?: OptimisticUpdate<Variables>;
  } = {}
) =>
  mutationOptions<Result, Variables, (() => void) | undefined>({
    mutationKey: [APP_QUERY_ROOT, name],
    mutationFn: send,
    scope: WRITES_SCOPE,
    meta: { invalidates },
    onMutate: optimistic
      ? (variables, { client }) =>
          applyOptimistically(client, () => optimistic(client, variables))
      : undefined,
    onError: (_error, _variables, undo) => undo?.(),
  });

/**
 * A `/v1` write, for `useMutation`. Writes go out in call order
 * (`WRITES_SCOPE`), each with `WRITE_TIMEOUT_MS`, unless `ordered` is
 * false: a slow call that changes nothing on screen, such as checking a
 * link, runs at once. `invalidates` says what reads again after
 * it (`Invalidates`), and `optimistic` shows what it will change before the
 * server answers, undone if it fails.
 */
export const v1Mutation = <Id extends PublicApiOperationId>(
  operationId: Id,
  {
    invalidates = "all",
    optimistic,
    ordered = true,
  }: {
    invalidates?: Invalidates;
    optimistic?: OptimisticUpdate<V1Input<Id>>;
    ordered?: boolean;
  } = {}
) =>
  mutationOptions<V1Result<Id>, V1Input<Id>, (() => void) | undefined>({
    mutationKey: [APP_QUERY_ROOT, operationId],
    mutationFn: (input) =>
      ordered ? sendV1Write(operationId, input) : appCall(operationId, input),
    ...(ordered ? { scope: WRITES_SCOPE } : {}),
    meta: { invalidates },
    onMutate: optimistic
      ? (input, { client }) =>
          applyOptimistically(client, () => optimistic(client, input))
      : undefined,
    onError: (_error, _input, undo) => undo?.(),
  });
