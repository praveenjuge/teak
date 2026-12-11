import { Effect } from "effect";
import { useMemo, useState } from "react";
import { v1Mutation } from "@/lib/appQueries";
import { skipToken, useMutation, useQuery } from "@/lib/appStore";
import { cardQueries } from "@/lib/queries/cards";
import { folderQueries } from "@/lib/queries/folders";
import { tagQueries } from "@/lib/queries/tags";
import { after, useScoped } from "@/lib/scoped";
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
    v1Mutation("requestTagSummary")
  ).mutateAsync;
  // A failed request is asked again a little later, a few times at most.
  const [request, setRequest] = useState<{
    sent: number;
    status: "failed" | "idle" | "sent";
  }>({ sent: 0, status: "idle" });
  useScoped(
    () =>
      tagSummary !== null ||
      request.status !== "idle" ||
      request.sent >= SUMMARY_REQUESTS
        ? Effect.void
        : Effect.sync(() =>
            setRequest(({ sent }) => ({ sent: sent + 1, status: "sent" }))
          ).pipe(
            Effect.andThen(
              // The request outlives this step: "sent" ends it at once.
              Effect.tryPromise(() => requestSummary({})).pipe(
                Effect.catch(() =>
                  Effect.sync(() =>
                    setRequest(({ sent }) => ({ sent, status: "failed" }))
                  )
                ),
                Effect.forkDetach
              )
            )
          ),
    [request, requestSummary, tagSummary]
  );
  useScoped(
    () =>
      request.status === "failed"
        ? after(SUMMARY_RETRY_MS, () =>
            setRequest(({ sent }) => ({ sent, status: "idle" }))
          )
        : Effect.void,
    [request.status]
  );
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
