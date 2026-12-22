import { Effect } from "effect";
import { useMemo, useRef } from "react";
import { useScoped } from "@/lib/scoped";
import { reportSearch } from "@/lib/searchAnalytics";
import type { CardsSearchQueryArgs } from "../lib/cardsSearchState";

export function useSearchAnalytics({
  active,
  cardsPending,
  queryArgs,
  resultCount,
  seekingFirstMatch,
  semanticPending,
}: {
  active: boolean;
  cardsPending: boolean;
  queryArgs: CardsSearchQueryArgs;
  resultCount: number;
  seekingFirstMatch: boolean;
  semanticPending: boolean;
}) {
  const pending =
    cardsPending || seekingFirstMatch || (resultCount === 0 && semanticPending);
  const searchKey = useMemo(() => JSON.stringify(queryArgs), [queryArgs]);
  const reportedSearchKeyRef = useRef<string | null>(null);
  useScoped(
    () =>
      Effect.sync(() => {
        if (!active || pending || reportedSearchKeyRef.current === searchKey) {
          return;
        }
        reportedSearchKeyRef.current = searchKey;
        reportSearch(queryArgs.searchQuery ?? "", resultCount);
      }),
    [active, pending, queryArgs.searchQuery, resultCount, searchKey]
  );
}
