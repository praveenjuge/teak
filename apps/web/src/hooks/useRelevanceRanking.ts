import { useMutation } from "@tanstack/react-query";
import { api } from "@teak/shared/appApi";
import type { Id } from "@teak/shared/model";
import { RELEVANCE_HOLD_MS } from "@teak/shared/search/relevance";
import { useEffect, useState } from "react";
import { appMutation } from "@/lib/appQueries";
import { APP_QUERY_ROOT } from "@/lib/appQueryClient";
import { semanticSearchText } from "../lib/cardsSearchState";

// What it stores reaches the screen through the card search it ranks.
const SEARCH_RESULTS = {
  invalidates: [[APP_QUERY_ROOT, api.cards.searchCardsPaginated]],
};

interface RelevanceSearchArgs {
  createdAtRange?: { end: number; start: number };
  favoritesOnly?: boolean;
  folderId?: Id<"folders">;
  folderQuery?: string;
  hexFilters?: string[];
  hueFilters?: string[];
  searchQuery?: string;
  showArchivedOnly?: boolean;
  showTrashOnly?: boolean;
  sort?: string;
  styleFilters?: string[];
  tag?: string;
  types?: string[];
}

export function useRelevanceRanking(
  args: RelevanceSearchArgs & { enabled?: boolean }
): { holding: boolean; useRelevanceScores: boolean } {
  const requestRelevanceScores = useMutation(
    appMutation(
      api.search.relevanceActions.requestRelevanceScores,
      SEARCH_RESULTS
    )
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

  useEffect(() => {
    if (!requestKey) {
      return;
    }
    let settled = false;
    const decide = (useScores: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      setDecided({ key: requestKey, useScores });
    };
    const timeout = setTimeout(() => decide(false), RELEVANCE_HOLD_MS);
    requestRelevanceScores(JSON.parse(requestKey))
      .then(({ outcome }) => decide(outcome === "ok"))
      .catch(() => decide(false));
    return () => {
      settled = true;
      clearTimeout(timeout);
    };
  }, [requestKey, requestRelevanceScores]);

  if (!requestKey) {
    return { holding: false, useRelevanceScores: false };
  }
  return decided?.key === requestKey
    ? { holding: false, useRelevanceScores: decided.useScores }
    : { holding: true, useRelevanceScores: false };
}
