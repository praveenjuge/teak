import { useAtomValue } from "@effect/atom-react";
import { type Ranking, rankingAtom } from "@/lib/searchRequests";
import { semanticSearchText } from "../lib/cardsSearchState";
import type { LibraryArgs } from "../lib/librarySearch";

export function useRelevanceRanking({
  enabled = true,
  ...search
}: LibraryArgs & { enabled?: boolean }): Ranking {
  const ranks =
    enabled &&
    search.sort === "relevance" &&
    semanticSearchText(search.searchQuery ?? "", search.folderQuery) !== "";
  return useAtomValue(rankingAtom(ranks ? search : null));
}
