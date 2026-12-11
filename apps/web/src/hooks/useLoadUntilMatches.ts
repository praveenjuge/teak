import { Effect } from "effect";
import { useCallback, useRef } from "react";
import { useScoped } from "@/lib/scoped";

/**
 * Keeps reading pages while none of the loaded cards shows, and again when a
 * page someone asked for added nothing shown: what's hidden (related cards
 * with "Hide related", a smart folder's filter) must not stall the grid.
 * Takes `useInfiniteQuery`'s own fields.
 */
export function useLoadUntilMatches({
  count,
  fetchNextPage,
  hasNextPage,
  isFetchingNextPage,
}: {
  count: number;
  fetchNextPage: () => Promise<unknown>;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
}) {
  const countAtLoadMoreRef = useRef<number | null>(null);
  const canLoadMore = hasNextPage && !isFetchingNextPage;
  const requestMore = useCallback(() => {
    countAtLoadMoreRef.current = count;
    if (canLoadMore) {
      fetchNextPage().catch(() => undefined);
    }
  }, [canLoadMore, count, fetchNextPage]);

  useScoped(
    () =>
      Effect.sync(() => {
        if (!canLoadMore) {
          return;
        }
        if (count === 0 || countAtLoadMoreRef.current === count) {
          requestMore();
        } else {
          countAtLoadMoreRef.current = null;
        }
      }),
    [canLoadMore, count, requestMore]
  );

  return { isSeekingFirstMatch: count === 0 && hasNextPage, requestMore };
}
