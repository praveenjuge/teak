import { Effect } from "effect";
import { type AppStore, hashKey, type Query } from "./appStore/store";

const RUNNING_STATUSES = new Set([
  "importing",
  "in_progress",
  "parsing",
  "pending",
  "queued",
  "running",
  "undoing",
  "uploading",
]);

const STAGE_RUNNING = new Set(["pending", "in_progress"]);

/**
 * Whether any processing stage is still running, the saved copy of a link
 * (`archive`) included: it never holds up a spinner (`isCardProcessing`),
 * but what it brings, such as the reader's article, can still arrive.
 */
const cardStillChanging = (processingStatus: unknown): boolean =>
  Object.values(
    (processingStatus ?? {}) as Record<string, { status?: string } | undefined>
  ).some(
    (stage) => stage?.status !== undefined && STAGE_RUNNING.has(stage.status)
  );

export const holdsWorkInProgress = (value: unknown, depth = 0): boolean => {
  if (depth > 4 || !value || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => holdsWorkInProgress(item, depth + 1));
  }
  const record = value as Record<string, unknown>;
  if ("processingStatus" in record) {
    return cardStillChanging(record.processingStatus);
  }
  if (
    record.isRefreshing === true ||
    (typeof record.status === "string" && RUNNING_STATUSES.has(record.status))
  ) {
    return true;
  }
  return [record.items, record.page, record.pages, record.job].some((nested) =>
    holdsWorkInProgress(nested, depth + 1)
  );
};

export function refreshWhenWorkSettles(
  store: AppStore,
  isAppQuery: (query: Query) => boolean
) {
  const working = new Map<string, boolean>();
  let scheduled = false;
  return store.subscribe((event) => {
    if (event.type !== "success") {
      return;
    }
    const { query } = event;
    if (!isAppQuery(query)) {
      return;
    }
    const hash = hashKey(query.queryKey);
    const now = holdsWorkInProgress(query.state.data);
    const before = working.get(hash) ?? false;
    working.set(hash, now);
    if (!before || now || scheduled) {
      return;
    }
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      Effect.runFork(store.invalidateQueries({ predicate: isAppQuery }));
    });
  });
}
