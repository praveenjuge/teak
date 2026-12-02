import { api } from "@teak/convex";
import type { Id } from "@teak/convex/_generated/dataModel";
import { RELEVANCE_HOLD_MS } from "@teak/convex/shared/search/relevance";
import { useEffect, useState } from "react";
import { useReadAction } from "@/lib/queryHooks";
import { semanticSearchText } from "../lib/cardsSearchState";

// The stored ranking reaches the screen through the search it ranks.
const SEARCH_RESULTS = { refreshes: [api.cards.searchCardsPaginated] };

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
  const requestRelevanceScores = useReadAction(
    api.search.relevanceActions.requestRelevanceScores,
    SEARCH_RESULTS
  );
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
