import {
  hashKey,
  type InfiniteData,
  infiniteQueryOptions,
  mutationOptions,
  type QueryClient,
  type QueryKey,
  queryOptions,
  type SkipToken,
  skipToken,
} from "@tanstack/react-query";
import type {
  BetterOmit,
  FunctionArgs,
  FunctionRef,
  FunctionResult,
  OptionalRestArgs,
  PaginationOptions,
} from "@teak/shared/appApi";
import { APP_API_FUNCTIONS } from "@teak/shared/appApiContract";
import { AppError } from "@teak/shared/appError";
import {
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
} from "@teak/shared/publicApiContract";
import type {
  V1Input,
  V1QueryParams,
  V1Result,
} from "@teak/shared/publicApiOperations";
import { callAppFunction, callAppFunctionAs, callV1, callV1As } from "./appApi";
import { APP_QUERY_ROOT, type Invalidates, writeState } from "./appQueryClient";

/**
 * Query and mutation options over the app API (`lib/appApi.ts`), for
 * TanStack Query's own hooks. `lib/queries/` names a factory for each read;
 * this module is the one place that knows the transport, so swapping it
 * changes nothing on a screen.
 *
 * A query's key is `["app", <function name>, <args>]`; a paginated query
 * keeps its pages under `["app", <function name>, <args>, "pages", <page
 * size>]`, read a
 * page at a time with `paginationOpts`.
 */

type Args = Record<string, unknown>;

export const appQueryKey = <Name extends string, A>(name: Name, args: A) =>
  [APP_QUERY_ROOT, name, args] as const;

const PAGES = "pages";

export const appPagesKey = <Name extends string, A>(
  name: Name,
  args: A,
  numItems: number
) => [APP_QUERY_ROOT, name, args, PAGES, numItems] as const;

/** One page request: `paginationOpts` as the backend takes it. */
export interface PageParam {
  cursor: string | null;
  numItems: number;
}

/** A page of a paginated read; the last one's cursor may be `null`. */
export interface Page<Item> {
  continueCursor: string | null;
  isDone: boolean;
  page: Item[];
}

/** The function and arguments a key built here asks for. */
export const requestOf = (
  queryKey: QueryKey,
  pageParam?: unknown
): { args: Args; name: string } => {
  const [, name, args] = queryKey as [string, string, Args];
  return {
    name,
    args:
      pageParam === undefined ? args : { ...args, paginationOpts: pageParam },
  };
};

/** A `/v1` refusal's body (`code`, `message` and the rest), or null. */
export const v1ErrorData = (
  error: unknown
): Readonly<Record<string, unknown>> | null =>
  error instanceof AppError &&
  typeof error.data === "object" &&
  error.data !== null &&
  !Array.isArray(error.data)
    ? error.data
    : null;

/** Whether a key's name is a `/v1` operation rather than an app function. */
export const isV1Operation = (name: string): name is PublicApiOperationId =>
  Object.hasOwn(PUBLIC_API_OPERATIONS, name);

/** A `/v1` list's input for one page: `limit`, and `cursor` after the first. */
export const v1PageInput = <Input extends { query?: object }>(
  input: Input,
  { cursor, numItems }: PageParam
): Input => ({
  ...input,
  query: { ...input.query, limit: numItems, ...(cursor ? { cursor } : {}) },
});

/**
 * Fetches what a key built here asks for: a `/v1` operation or an app
 * function, with `token` when one is given (the server's first-load seeds)
 * and the browser's session otherwise.
 */
export const fetchKey = (
  queryKey: QueryKey,
  pageParam?: unknown,
  token?: string | null
): Promise<unknown> => {
  const [, name, input] = queryKey as [string, string, Args];
  if (isV1Operation(name)) {
    // A request takes only `params`, `query` and `body`: `retryKey` stays
    // in the key.
    const v1Input = (
      pageParam === undefined
        ? input
        : v1PageInput(input, pageParam as PageParam)
    ) as never;
    return token === undefined
      ? callV1(name, v1Input)
      : callV1As(token, name, v1Input);
  }
  const { args } = requestOf(queryKey, pageParam);
  return token === undefined
    ? callAppFunction(name, args)
    : callAppFunctionAs(token, name as never, args as never);
};

/**
 * Reads one key, keeping what's cached when a write overtook the read: an
 * answer that left before a write landed may predate it, and would undo the
 * write's optimistic update until the refresh after it. A first answer (no
 * cache yet) is kept; that refresh corrects it too.
 *
 * A read never takes the query's abort signal. With it, TanStack cancels a
 * read whose last reader unmounts and puts the query back as it was when the
 * read began, dropping anything set since: a page load's seeds, an
 * optimistic update. Without it, the read finishes and fills the cache.
 */
async function readKey(
  client: QueryClient,
  queryKey: QueryKey,
  pageParam: unknown,
  load: () => Promise<unknown> = () => fetchKey(queryKey, pageParam)
) {
  const before = writeState();
  const result = await load();
  const after = writeState();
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
}

type QueryName = FunctionRef<"query">;

// A skipped read's args in its key, so it never shows another read's answer.
const SKIPPED = "skipped";

/**
 * A read of one app API query, or `skipToken` to not run it (it then shows
 * nothing, whatever else is cached).
 */
export const appQuery = <Name extends QueryName>(
  name: Name,
  args: FunctionArgs<Name> | SkipToken = {} as FunctionArgs<Name>
) =>
  queryOptions({
    queryKey: appQueryKey(name, args === skipToken ? SKIPPED : args),
    queryFn:
      args === skipToken
        ? skipToken
        : ({ client, queryKey }) =>
            readKey(client, queryKey, undefined) as Promise<
              FunctionResult<Name>
            >,
  });

/** A query read a page at a time, as Teak's card searches are. */
export type PageQueryName = {
  [Name in QueryName]: FunctionArgs<Name> extends {
    paginationOpts: PaginationOptions;
  }
    ? FunctionResult<Name> extends { isDone: boolean; page: unknown[] }
      ? Name
      : never
    : never;
}[QueryName];

export type PageQueryArgs<Name extends PageQueryName> = BetterOmit<
  FunctionArgs<Name>,
  "paginationOpts"
>;

export type PageItem<Name extends PageQueryName> =
  FunctionResult<Name>["page"][number];

/** The request for the page after `last`, or none once it was the last. */
const nextPage =
  (numItems: number) =>
  (last: Page<unknown>): PageParam | undefined =>
    last.isDone || last.continueCursor === null
      ? undefined
      : { cursor: last.continueCursor, numItems };

/** A paginated read, `numItems` a page, or `skipToken` to not run it. */
export const appPages = <Name extends PageQueryName>(
  name: Name,
  args: PageQueryArgs<Name> | SkipToken,
  numItems: number
) =>
  infiniteQueryOptions({
    queryKey: appPagesKey(name, args === skipToken ? SKIPPED : args, numItems),
    queryFn:
      args === skipToken
        ? skipToken
        : ({ client, pageParam, queryKey }) =>
            readKey(client, queryKey, pageParam) as Promise<
              Page<PageItem<Name>>
            >,
    initialPageParam: { cursor: null, numItems } as PageParam,
    getNextPageParam: nextPage(numItems),
  });

/** Every page's items in order, for `select`. */
export const pageItems = <Item>(data: InfiniteData<Page<Item>, unknown>) =>
  data.pages.flatMap((page) => page.page);

/** How long a write may take once sent. */
export const WRITE_TIMEOUT_MS = 30_000;

/** A write that took longer than `WRITE_TIMEOUT_MS`. */
export class WriteTimeoutError extends Error {
  constructor(name: string) {
    super(`${name} took too long to answer`);
  }
}

/** The scope every mutation shares, so they reach the server in call order. */
export const WRITES_SCOPE = { id: "app-writes" };

/**
 * Sends a mutation, stopping it once it has taken too long: only then does
 * the next one go, so writes never land out of order (a tag edit sends the
 * whole list) and one that never answers can't hold up every write after it.
 */
const sendWithTimeout = async (name: string, args: Args) => {
  try {
    return await callAppFunction(name, args, {
      signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new WriteTimeoutError(name);
    }
    throw error;
  }
};

type WriteName = FunctionRef<"mutation" | "action">;

/** What a write predicts it will change, applied to the cache at once. */
export type OptimisticUpdate<Variables> = (
  client: QueryClient,
  args: Variables
) => void;

/**
 * Applies an optimistic update and returns how to undo it: each query it
 * changed goes back, unless something changed it since (another write's
 * update or a fresh answer), which the refresh after the write corrects.
 */
const applyOptimistically = (client: QueryClient, update: () => void) => {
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
 * A mutation or action, for `useMutation`. A mutation goes out in call order
 * (`WRITES_SCOPE`), each with `WRITE_TIMEOUT_MS`; an action runs at once.
 * `invalidates` says what reads again after it (`Invalidates`), and
 * `optimistic` shows what it will change before the server answers, undone
 * if it fails.
 */
export const appMutation = <Name extends WriteName>(
  name: Name,
  {
    invalidates = "all",
    optimistic,
  }: {
    invalidates?: Invalidates;
    optimistic?: OptimisticUpdate<FunctionArgs<Name>>;
  } = {}
) => {
  const kind = APP_API_FUNCTIONS[name as keyof typeof APP_API_FUNCTIONS];
  return mutationOptions<
    FunctionResult<Name>,
    Error,
    OptionalRestArgs<Name>[0],
    (() => void) | undefined
  >({
    mutationKey: [APP_QUERY_ROOT, name],
    mutationFn: (args) =>
      (kind === "mutation"
        ? sendWithTimeout(name, args ?? {})
        : callAppFunction(name, args ?? {})) as Promise<FunctionResult<Name>>,
    ...(kind === "mutation" ? { scope: WRITES_SCOPE } : {}),
    meta: { invalidates },
    onMutate: optimistic
      ? (args, { client }) =>
          applyOptimistically(client, () =>
            optimistic(client, (args ?? {}) as FunctionArgs<Name>)
          )
      : undefined,
    onError: (_error, _args, undo) => undo?.(),
  });
};

/**
 * A `/v1` read's input as its key holds it: `retryKey` stays in the key
 * only, so a retry after an error reads afresh instead of the failed entry.
 */
export type V1KeyInput<Id extends PublicApiOperationId> = V1Input<Id> & {
  retryKey?: string;
};

// The same reads and writes over the public API (`/v1`), keyed
// `["app", <operation ID>, <input>]`, which the web app is moving onto.

const v1Read = <Id extends PublicApiOperationId, Result>(
  operationId: Id,
  input: V1KeyInput<Id> | SkipToken,
  accepts: (error: unknown) => boolean
) =>
  queryOptions({
    queryKey: appQueryKey(operationId, input === skipToken ? SKIPPED : input),
    queryFn:
      input === skipToken
        ? skipToken
        : ({ client, queryKey }) =>
            readKey(client, queryKey, undefined, () =>
              fetchKey(queryKey).catch((error: unknown) => {
                if (accepts(error)) {
                  return null;
                }
                throw error;
              })
            ) as Promise<Result>,
  });

/** A `/v1` read, or `skipToken` to not run it. */
export const v1Query = <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1KeyInput<Id> | SkipToken = {} as V1KeyInput<Id>
) => v1Read<Id, V1Result<Id>>(operationId, input, () => false);

/**
 * `v1Query` that answers `null` instead of failing on the errors `accepts`
 * takes, such as a signed-in person with no account yet.
 */
export const v1QueryOrNull = <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1KeyInput<Id> | SkipToken,
  accepts: (error: unknown) => boolean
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
    queryKey: appPagesKey(
      operationId,
      input === skipToken ? SKIPPED : input,
      limit
    ),
    queryFn:
      input === skipToken
        ? skipToken
        : ({ client, pageParam, queryKey }) =>
            readKey(client, queryKey, pageParam) as Promise<V1Result<Id>>,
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
export const sendV1Write = async <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1Input<Id>
): Promise<V1Result<Id>> => {
  try {
    return await callV1(operationId, input, {
      signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new WriteTimeoutError(operationId);
    }
    throw error;
  }
};

/**
 * A write that picks its `/v1` call from what it's given, such as a card
 * edit whose field names the operation, for `useMutation`. It goes out in
 * call order with every other write (`sendV1Write` in `send`), and
 * `invalidates` and `optimistic` work as for `v1Mutation`.
 */
export const v1Write = <Variables, Result>(
  name: string,
  send: (variables: Variables) => Promise<Result>,
  {
    invalidates = "all",
    optimistic,
  }: {
    invalidates?: Invalidates;
    optimistic?: OptimisticUpdate<Variables>;
  } = {}
) =>
  mutationOptions<Result, Error, Variables, (() => void) | undefined>({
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
 * link, runs at once. `invalidates` and `optimistic` work as for
 * `appMutation`.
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
  mutationOptions<V1Result<Id>, Error, V1Input<Id>, (() => void) | undefined>({
    mutationKey: [APP_QUERY_ROOT, operationId],
    mutationFn: (input) =>
      ordered ? sendV1Write(operationId, input) : callV1(operationId, input),
    ...(ordered ? { scope: WRITES_SCOPE } : {}),
    meta: { invalidates },
    onMutate: optimistic
      ? (input, { client }) =>
          applyOptimistically(client, () => optimistic(client, input))
      : undefined,
    onError: (_error, _input, undo) => undo?.(),
  });

/** A factory for one query's options, for the per-module `lib/queries/`. */
export const queryFactory =
  <Name extends QueryName>(name: Name) =>
  (...args: OptionalRestArgs<Name> | [SkipToken]) =>
    appQuery(name, args[0] as FunctionArgs<Name> | SkipToken | undefined);
