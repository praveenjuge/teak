import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { useMemo } from "react";
import { skipToken, useQuery } from "@/lib/appStore";
import { cardQueries } from "@/lib/queries/cards";
import { folderQueries } from "@/lib/queries/folders";
import { tagQueries } from "@/lib/queries/tags";
import { requestTagSummaryAtom } from "@/lib/tagSummaryRequest";
import type { SearchSuggestionSources } from "../components/search/searchSuggestions";
import { type FolderSummary, manualFolders } from "../lib/folders";

const NOTHING = Atom.make(null);

export function useSearchSuggestionSources(
  enabled: boolean
): SearchSuggestionSources {
  const skip = enabled ? {} : skipToken;
  const { data: tagSummary } = useQuery(tagQueries.summary(skip));
  // Someone who never opened Tags has no summary yet: ask for it, as Tags
  // does, and the reads that follow a write pick it up once it's built.
  useAtomValue(tagSummary === null ? requestTagSummaryAtom : NOTHING);
  const folders: FolderSummary[] | undefined = useQuery(
    folderQueries.list(skip)
  ).data;
  const { data: sites } = useQuery(
    cardQueries.topSites(enabled ? { limit: 20 } : skipToken)
  );
  return useMemo(
    () => ({
      tags: tagSummary?.items,
      folders: folders === undefined ? undefined : manualFolders(folders),
      sites,
    }),
    [folders, sites, tagSummary?.items]
  );
}
