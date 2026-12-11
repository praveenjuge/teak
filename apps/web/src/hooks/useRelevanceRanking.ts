import { RELEVANCE_HOLD_MS } from "@teak/shared/search/relevance";
import { Effect } from "effect";
import { useState } from "react";
import { v1Mutation } from "@/lib/appQueries";
import { APP_QUERY_ROOT } from "@/lib/appQueryClient";
import { useMutation } from "@/lib/appStore";
import { useScoped } from "@/lib/scoped";
import { semanticSearchText } from "../lib/cardsSearchState";
import { type LibraryArgs, libraryQuery } from "../lib/librarySearch";

// What it stores reaches the screen through the card search it ranks.
const SEARCH_RESULTS = {
  invalidates: [[APP_QUERY_ROOT, "listLibraryCards"]],
  ordered: false,
};

export function useRelevanceRanking(
  args: LibraryArgs & { enabled?: boolean }
): { holding: boolean; useRelevanceScores: boolean } {
  const requestRelevanceScores = useMutation(
    v1Mutation("requestLibraryRelevance", SEARCH_RESULTS)
  ).mutateAsync;
  const { enabled = true, ...searchArgs } = args;
  const active =
    enabled &&
    searchArgs.sort === "relevance" &&
    semanticSearchText(searchArgs.searchQuery ?? "", searchArgs.folderQuery) !==
      "";
  const requestKey = active ? JSON.stringify(searchArgs) : null;
  const [decided, setDecided] = useState<{
    key: string;
    useScores: boolean;
  } | null>(null);

  useScoped(
    () =>
      requestKey
        ? Effect.tryPromise(() =>
            requestRelevanceScores({
              body: libraryQuery(JSON.parse(requestKey) as LibraryArgs),
            })
          ).pipe(
            Effect.map(({ outcome }) => outcome === "ok"),
            Effect.orElseSucceed(() => false),
            // Held no longer than this: then the plain order shows.
            Effect.timeoutOrElse({
              duration: RELEVANCE_HOLD_MS,
              orElse: () => Effect.succeed(false),
            }),
            Effect.flatMap((useScores) =>
              Effect.sync(() => setDecided({ key: requestKey, useScores }))
            ),
            Effect.forkScoped
          )
        : Effect.void,
    [requestKey, requestRelevanceScores]
  );

  if (!requestKey) {
    return { holding: false, useRelevanceScores: false };
  }
  return decided?.key === requestKey
    ? { holding: false, useRelevanceScores: decided.useScores }
    : { holding: true, useRelevanceScores: false };
}
