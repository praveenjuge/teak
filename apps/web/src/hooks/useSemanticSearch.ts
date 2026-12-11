import { Effect, Fiber } from "effect";
import { useCallback, useMemo, useState } from "react";
import { v1Mutation } from "@/lib/appQueries";
import { APP_QUERY_ROOT } from "@/lib/appQueryClient";
import { useMutation } from "@/lib/appStore";
import { useScoped } from "@/lib/scoped";
import { semanticSearchText } from "../lib/cardsSearchState";

// What it stores reaches the screen through the card search it ranks.
const SEARCH_RESULTS = {
  invalidates: [[APP_QUERY_ROOT, "listLibraryCards"]],
  ordered: false,
};

/**
 * How long a search that found no words waits for its meaning matches before
 * it shows the empty state: the action gives up on the Core Worker after 5 s
 * (`GRID_SEMANTIC_TIMEOUT_MS`), so this only caps an action that never
 * answers. A cold meaning search takes about 2 s; giving up at 1.5 s showed
 * "Nothing found" before its matches landed.
 */
export const SEMANTIC_EMPTY_STATE_WAIT_MS = 6000;
/**
 * An action answers without waiting for the grid's query to read the ranking
 * it stored, so a found ranking gets this long to reach the grid.
 */
export const SEMANTIC_RESULTS_LAND_MS = 500;

export type SemanticSearchOutcome =
  | "ok"
  | "skipped"
  | "rate_limited"
  | "unavailable"
  | "pending"
  | "anchor_unavailable";

export function useSemanticSearch(args: {
  enabled?: boolean;
  folderId?: string;
  folderQuery?: string;
  searchQuery?: string;
}): {
  isPending: boolean;
  outcome: SemanticSearchOutcome | null;
  retry: () => void;
} {
  const requestSemanticResults = useMutation(
    v1Mutation("requestLibraryMeaning", SEARCH_RESULTS)
  ).mutateAsync;
  const { enabled = true, folderId, folderQuery } = args;
  const searchQuery = args.searchQuery ?? "";
  const text = enabled ? semanticSearchText(searchQuery, folderQuery) : "";
  const [pendingFor, setPendingFor] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{
    key: string;
    outcome: SemanticSearchOutcome;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const requestKey = text
    ? JSON.stringify([searchQuery, folderId ?? null, folderQuery ?? null])
    : null;

  const request = useMemo(
    () => (requestKey ? { attempt, key: requestKey } : null),
    [attempt, requestKey]
  );

  useScoped(() => {
    if (!request) {
      return Effect.sync(() => setPendingFor(null));
    }
    // A superseded request (a newer query, or a retry of this one) is
    // interrupted, so it can't overwrite the current answer or end the
    // current wait when it lands.
    const settle = Effect.sync(() =>
      setPendingFor((current) => (current === request.key ? null : current))
    );
    const answered = Effect.tryPromise(() =>
      requestSemanticResults({
        body: {
          q: searchQuery,
          ...(folderId ? { folder: folderId } : {}),
          ...(folderQuery === undefined ? {} : { folderQuery }),
        },
      })
    ).pipe(
      Effect.map(({ outcome }): SemanticSearchOutcome => outcome),
      Effect.orElseSucceed((): SemanticSearchOutcome => "unavailable")
    );
    return Effect.gen(function* () {
      yield* Effect.sync(() => setPendingFor(request.key));
      const waiting = yield* Effect.forkScoped(
        Effect.sleep(SEMANTIC_EMPTY_STATE_WAIT_MS).pipe(Effect.andThen(settle))
      );
      yield* Effect.forkScoped(
        Effect.gen(function* () {
          const outcome = yield* answered;
          yield* Fiber.interrupt(waiting);
          yield* Effect.sync(() => setAnswer({ key: request.key, outcome }));
          if (outcome === "ok") {
            yield* Effect.sleep(SEMANTIC_RESULTS_LAND_MS);
          }
          yield* settle;
        })
      );
    });
  }, [folderId, folderQuery, request, requestSemanticResults, searchQuery]);

  return {
    isPending: requestKey !== null && pendingFor === requestKey,
    outcome: answer && answer.key === requestKey ? answer.outcome : null,
    retry,
  };
}
