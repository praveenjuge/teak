import {
  parseSearchQuery,
  searchExpressionQualifiers,
  searchOperatorsUsed,
} from "@teak/shared";
import { captureEvent } from "@teak/shared/analytics";
import { Effect } from "effect";
import { useMemo, useRef } from "react";
import { useScoped } from "@/lib/scoped";
import type { CardsSearchQueryArgs } from "../lib/cardsSearchState";

/**
 * Reports each search once its answer has settled: how many cards it found,
 * and which qualifiers and operators it used.
 */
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
  /** A search by meaning can still add cards to an empty answer. */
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
        const parsed = parseSearchQuery(queryArgs.searchQuery ?? "");
        const qualifiers = Array.from(
          new Set(
            [
              ...parsed.qualifiers,
              ...searchExpressionQualifiers(parsed.expression),
            ].map((qualifier) => qualifier.key)
          )
        );
        captureEvent("search_performed", {
          ...(qualifiers.length > 0 ? { qualifiers } : {}),
          result_count: resultCount,
          zero_result: resultCount === 0,
        });
        if (parsed.expression) {
          captureEvent("search_operator_used", searchOperatorsUsed(parsed));
        }
      }),
    [active, pending, queryArgs.searchQuery, resultCount, searchKey]
  );
}
