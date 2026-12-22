import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { type MeaningSearch, meaningAtom } from "@/lib/searchRequests";
import { semanticSearchText } from "../lib/cardsSearchState";

export function useSemanticSearch({
  enabled = true,
  folderId,
  folderQuery,
  searchQuery = "",
}: {
  enabled?: boolean;
  folderId?: string;
  folderQuery?: string;
  searchQuery?: string;
}): MeaningSearch & { retry: () => void } {
  const atom = meaningAtom(
    enabled && semanticSearchText(searchQuery, folderQuery)
      ? { folderId, folderQuery, searchQuery }
      : null
  );
  return { ...useAtomValue(atom), retry: useAtomRefresh(atom) };
}
