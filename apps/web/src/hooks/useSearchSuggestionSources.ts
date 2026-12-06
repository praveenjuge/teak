import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@teak/shared/appApi";
import { useEffect, useMemo, useState } from "react";
import { appMutation } from "@/lib/appQueries";
import { cardQueries } from "@/lib/queries/cards";
import { folderQueries } from "@/lib/queries/folders";
import { tagQueries } from "@/lib/queries/tags";
import type { SearchSuggestionSources } from "../components/search/searchSuggestions";
import { type FolderSummary, manualFolders } from "../lib/folders";

// A failed request for a first tag summary is asked again this often, this
// many times in all.
const SUMMARY_RETRY_MS = 30_000;
const SUMMARY_REQUESTS = 3;

export function useSearchSuggestionSources(
  enabled: boolean
): SearchSuggestionSources {
  const skip = enabled ? {} : skipToken;
  const { data: tagSummary } = useQuery(tagQueries.summary(skip));
  // Someone who never opened Tags has no summary yet: ask for it, as Tags
  // does, and the reads that follow a write pick it up once it's built.
  const requestSummary = useMutation(
    appMutation(api.tags.requestTagSummary)
  ).mutateAsync;
  // A failed request is asked again a little later, a few times at most.
  const [request, setRequest] = useState<{
    sent: number;
    status: "failed" | "idle" | "sent";
  }>({ sent: 0, status: "idle" });
  useEffect(() => {
    if (
      tagSummary !== null ||
      request.status !== "idle" ||
      request.sent >= SUMMARY_REQUESTS
    ) {
      return;
    }
    setRequest(({ sent }) => ({ sent: sent + 1, status: "sent" }));
    requestSummary({}).catch(() => {
      setRequest(({ sent }) => ({ sent, status: "failed" }));
    });
  }, [request, requestSummary, tagSummary]);
  useEffect(() => {
    if (request.status !== "failed") {
      return;
    }
    const retry = setTimeout(
      () => setRequest(({ sent }) => ({ sent, status: "idle" })),
      SUMMARY_RETRY_MS
    );
    return () => clearTimeout(retry);
  }, [request.status]);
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
