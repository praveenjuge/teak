import { Effect, PubSub } from "effect";
import { type AppStore, hashKey, type Query } from "./appStore/store";

/**
 * Whether an answer holds a card or job Teak is still working on: the server
 * says so with `isProcessing`, on the card or job itself.
 */
export const holdsWorkInProgress = (value: unknown, depth = 0): boolean => {
  if (depth > 4 || !value || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => holdsWorkInProgress(item, depth + 1));
  }
  const record = value as Record<string, unknown>;
  return (
    record.isProcessing === true ||
    [record.items, record.page, record.pages, record.job].some((nested) =>
      holdsWorkInProgress(nested, depth + 1)
    )
  );
};

/**
 * Reads everything `isAppQuery` picks again as soon as an answer shows that
 * work under way has ended, since what it made can show anywhere.
 */
export const refreshWhenWorkSettles = Effect.fnUntraced(function* (
  store: AppStore,
  isAppQuery: (query: Query) => boolean
) {
  const working = new Map<string, boolean>();
  const settles = (query: Query) => {
    if (!isAppQuery(query)) {
      return false;
    }
    const hash = hashKey(query.queryKey);
    const now = holdsWorkInProgress(query.state.data);
    const before = working.get(hash) ?? false;
    working.set(hash, now);
    return before && !now;
  };
  const answers = yield* PubSub.subscribe(store.answers);
  yield* PubSub.takeAll(answers).pipe(
    // Every one is looked at; those that came together refresh once.
    Effect.flatMap((queries) =>
      queries.map(settles).includes(true)
        ? store.refresh({ predicate: isAppQuery })
        : Effect.void
    ),
    Effect.forever,
    Effect.forkScoped
  );
});
