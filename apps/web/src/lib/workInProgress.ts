import type { Query, QueryClient } from "@tanstack/react-query";

// The statuses of a job still running: a tag operation, a folder rule run,
// an import or export, a link check or paste.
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

/**
 * Whether a query's answer shows work that can still change it: a card being
 * processed (in a list's `items` or a page's), a job running (on its own or
 * under `job`, as an export is), or a summary about to be rebuilt
 * (`isRefreshing`).
 */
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

/**
 * When an answer that showed work in progress settles, everything else on
 * screen reads again too: the work may have changed it (vault setup adds the
 * first cards; a finished import adds many), and those queries had nothing
 * of their own to poll for.
 */
export function refreshWhenWorkSettles(
  client: QueryClient,
  isAppQuery: (query: Query) => boolean
) {
  const working = new WeakMap<Query, boolean>();
  let scheduled = false;
  return client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") {
      return;
    }
    const { query } = event;
    if (!isAppQuery(query)) {
      return;
    }
    const now = holdsWorkInProgress(query.state.data);
    const before = working.get(query) ?? false;
    working.set(query, now);
    if (!before || now || scheduled) {
      return;
    }
    // One refresh for every answer that settles in the same moment.
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      client
        .invalidateQueries({ predicate: isAppQuery })
        .catch(() => undefined);
    });
  });
}
