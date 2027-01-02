import type { PublicApiOperationId } from "@teak/api/contract";
import type { V1Input, V1QueryParams, V1Result } from "@teak/api/operations";
import { Effect, Schema } from "effect";
import { appCall } from "./appApi";
import {
  APP_QUERY_ROOT,
  type Invalidates,
  readAfterWrites,
  type WriteState,
  writeState,
} from "./appQueryClient";
import {
  type AppStore,
  hashKey,
  type InfiniteData,
  infiniteQueryOptions,
  type MutationOptions,
  type QueryKey,
  queryOptions,
  type SkipToken,
  skipToken,
} from "./appStore/store";
import { cachedCard } from "./cardQueryOptimisticUpdates";
import type { ClientCard } from "./cardTypes";
import type { LibraryQuery } from "./librarySearch";
import { keepNewestLinks } from "./localLibrary/links";
import { localPage, readsLocally } from "./localLibrary/reader";
import { tileTextWriter } from "./markdownLater";
import { refusalOf, type V1Refusal } from "./v1Errors";
import { answerWithEdits, type HeldCards, waitingEdits } from "./waitingEdits";
import { withWaitingNotes } from "./waitingNotes";

/**
 * Read and write options over the public API, for the app store's hooks. This
 * module is the one place that knows the transport.
 *
 * A read's key is `["app", <operation ID>, <input>]`; a list read a page at a
 * time adds `"pages", <page size>`.
 */

export const PAGE_FRESH_MS = 5000;

const queryKeyOf = <Name extends string, A>(name: Name, args: A) =>
  [APP_QUERY_ROOT, name, args] as const;

const pagesKeyOf = <Name extends string, A>(
  name: Name,
  args: A,
  numItems: number
) => [APP_QUERY_ROOT, name, args, "pages", numItems] as const;

export interface PageParam {
  cursor: string | null;
  numItems: number;
}

interface CardPage {
  readonly items: readonly ClientCard[];
}

export const inputOf = (queryKey: QueryKey): Record<string, unknown> =>
  (queryKey as [string, string, Record<string, unknown>])[2];

export const v1ErrorData = (
  error: unknown
): Readonly<Record<string, unknown>> | null => refusalOf(error)?.data ?? null;

export const v1PageInput = <Input extends { query?: object }>(
  input: Input,
  { cursor, numItems }: PageParam
): Input => ({
  ...input,
  query: { ...input.query, limit: numItems, ...(cursor ? { cursor } : {}) },
});

/** The cards this page has: those the read of `queryKey` holds first. */
const heldBy =
  (client: AppStore, queryKey: QueryKey): HeldCards =>
  (cardId) =>
    client
      .getQueryData<{ items?: ClientCard[] }>(queryKey)
      ?.items?.find((card) => card.id === cardId) ??
    cachedCard(client, cardId) ??
    undefined;

/** Fetches what a key built here asks for, as the signed-in person. */
export const fetchKey = (
  queryKey: QueryKey,
  pageParam?: unknown,
  held: HeldCards = () => undefined
): Effect.Effect<unknown, unknown> => {
  const libraryQuery = () => (inputOf(queryKey).query ?? {}) as LibraryQuery;
  const local =
    pageParam === undefined
      ? undefined
      : localPage(queryKey, pageParam as PageParam);
  if (local) {
    const { cursor } = pageParam as PageParam;
    // The copy is read last: a change that came during a wait after it would
    // miss the list, since a read asked for meanwhile joins this one.
    const page = Effect.flatMap(tileTextWriter, (withTileTexts) =>
      Effect.map(local, (answer) => {
        const { items, ...rest } = answer as { items: ClientCard[] };
        return { ...rest, items: withTileTexts(items) };
      })
    );
    return cursor === null
      ? Effect.map(page, (first) => withWaitingNotes(first, libraryQuery()))
      : page;
  }
  if ((pageParam as PageParam | undefined)?.cursor?.startsWith("local:")) {
    // The local copy that issued this cursor closed: the list ends here
    // until it reads again from the top.
    return Effect.succeed({
      items: [],
      pageInfo: { hasMore: false, nextCursor: null },
    });
  }
  const [, name, input] = queryKey as [string, PublicApiOperationId, object];
  const v1Input = (
    pageParam === undefined ? input : v1PageInput(input, pageParam as PageParam)
  ) as never;
  return Effect.suspend(() => {
    const asked = waitingEdits();
    return Effect.map(appCall(name, v1Input), (answer) =>
      // The notes first: an edit can hide which card one became.
      answerWithEdits(
        name,
        input,
        answer &&
          name === "listLibraryCards" &&
          (pageParam as PageParam | undefined)?.cursor === null
          ? withWaitingNotes(answer as { items: ClientCard[] }, libraryQuery())
          : answer,
        asked,
        held
      )
    );
  });
};

/**
 * Reads one key, keeping what's cached when a write overtook the read: that
 * answer may predate the write and would undo its optimistic update.
 *
 * A read never takes the query's abort signal. With it, the store would cancel
 * a read whose last reader unmounts and put the query back as it was when the
 * read began, dropping anything set since.
 */
const readKey = (
  client: AppStore,
  queryKey: QueryKey,
  pageParam: unknown,
  load: Effect.Effect<unknown, unknown> = fetchKey(
    queryKey,
    pageParam,
    heldBy(client, queryKey)
  )
): Effect.Effect<unknown, unknown> =>
  Effect.suspend(() => {
    const before = writeState(client, queryKey);
    const answer = readsLocally(queryKey)
      ? Effect.map(load, (page) =>
          withShownLinks(client.getQueryData(queryKey), page)
        )
      : load;
    return answer.pipe(
      Effect.flatMap((result) => {
        const kept = keptAfterWrites(
          client,
          queryKey,
          pageParam,
          before,
          result
        );
        return kept === result
          ? Effect.succeed(result)
          : Effect.as(readAfterWrites(client, queryKey), kept);
      })
    );
  });

/**
 * The browser's own copy can hold older links to the pictures the server's
 * page already shows. Those on the page stay, so they don't load again.
 */
const withShownLinks = (held: unknown, page: unknown) => {
  const shown = new Map(
    ((held as InfiniteData<CardPage, PageParam> | undefined)?.pages ?? [])
      .flatMap(({ items }) => items)
      .map((card) => [card.id, card])
  );
  const answer = page as CardPage;
  return {
    ...answer,
    items: answer.items.map((card) =>
      keepNewestLinks(shown.get(card.id), card)
    ),
  };
};

const keptAfterWrites = (
  client: AppStore,
  queryKey: QueryKey,
  pageParam: unknown,
  before: WriteState,
  result: unknown
) => {
  const after = writeState(client, queryKey);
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

export const WRITE_TIMEOUT_MS = 30_000;

export class V1WriteTimedOut extends Schema.TaggedError<V1WriteTimedOut>()(
  "V1WriteTimedOut",
  { operationId: Schema.String }
) {
  override get message() {
    return `${this.operationId} took too long to answer`;
  }
}

export const WRITES_SCOPE = { id: "app-writes" };

export type OptimisticUpdate<Variables> = (
  client: AppStore,
  args: Variables
) => void;

const undoable =
  <Variables>(update: OptimisticUpdate<Variables>) =>
  (client: AppStore, variables: Variables) => {
    const root = { queryKey: [APP_QUERY_ROOT] };
    const before = new Map(
      client.getQueriesData(root).map(([key, data]) => [hashKey(key), data])
    );
    update(client, variables);
    const changed = client
      .getQueriesData(root)
      .filter(([key, data]) => before.get(hashKey(key)) !== data);
    return () => {
      for (const [key, after] of changed) {
        if (client.getQueryData(key) === after) {
          client.restoreQueryData(key, before.get(hashKey(key)));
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
              fetchKey(queryKey, undefined, heldBy(client, queryKey)).pipe(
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

export interface V1Page<Item> {
  items: Item[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
}

export type V1PageOperation = {
  [Id in PublicApiOperationId]: V1Result<Id> extends V1Page<unknown>
    ? V1QueryParams<Id> extends { cursor?: unknown }
      ? Id
      : never
    : never;
}[PublicApiOperationId];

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

export const v1PageItems = <Item>(
  data: InfiniteData<V1Page<Item>, unknown>
): Item[] => data.pages.flatMap((page) => page.items);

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
): MutationOptions<Result, Variables> => ({
  mutationKey: [APP_QUERY_ROOT, name],
  mutationFn: send,
  scope: WRITES_SCOPE,
  meta: { invalidates },
  optimistic: optimistic && undoable(optimistic),
});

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
): MutationOptions<V1Result<Id>, V1Input<Id>> => ({
  mutationKey: [APP_QUERY_ROOT, operationId],
  mutationFn: (input) =>
    ordered ? sendV1Write(operationId, input) : appCall(operationId, input),
  ...(ordered ? { scope: WRITES_SCOPE } : {}),
  meta: { invalidates },
  optimistic: optimistic && undoable(optimistic),
});
