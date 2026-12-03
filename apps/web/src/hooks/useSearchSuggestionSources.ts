import { api } from "@teak/convex";
import { useEffect, useMemo, useRef } from "react";
import { useMutation, useQuery } from "@/lib/queryHooks";
import type { SearchSuggestionSources } from "../components/search/searchSuggestions";
import { type FolderSummary, manualFolders } from "../lib/folders";

export function useSearchSuggestionSources(
  enabled: boolean
): SearchSuggestionSources {
  const skip = enabled ? {} : "skip";
  const tagSummary = useQuery(api.tags.listTagSummary, skip);
  // Someone who never opened Tags has no summary yet: ask for it, as Tags
  // does, and the reads that follow a write pick it up once it's built.
  const requestSummary = useMutation(api.tags.requestTagSummary);
  const requested = useRef(false);
  useEffect(() => {
    if (tagSummary !== null || requested.current) {
      return;
    }
    requested.current = true;
    // A failed request is asked again the next time search opens.
    requestSummary({}).catch(() => {
      requested.current = false;
    });
  }, [requestSummary, tagSummary]);
  const folders: FolderSummary[] | undefined = useQuery(
    api.folders.listFolders,
    skip
  );
  const sites = useQuery(
    api.cards.listTopSites,
    enabled ? { limit: 20 } : "skip"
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
