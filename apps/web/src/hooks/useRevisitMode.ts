import type { BulkCardAction } from "@teak/shared/bulkCardActions";
import { Effect } from "effect";
import { useCallback, useRef } from "react";
import { useScoped } from "@/lib/scoped";
import type { BulkRunResult } from "../lib/bulkCardActions";
import type { BulkActionOptions } from "../lib/cardRunner";
import type { LibrarySort } from "../lib/searchUrlState";
import type { SearchUrlWriteOptions } from "./useCardsSearchController";

export interface UseRevisitModeOptions {
  archiveOrTrash: boolean;
  cardOpen: boolean;
  empty: boolean;
  librarySort: LibrarySort;
  reshuffle: (options?: SearchUrlWriteOptions) => void;
  runBulkAction: (
    action: BulkCardAction,
    cardIds: string[],
    options?: BulkActionOptions
  ) => Effect.Effect<BulkRunResult>;
  setSort: (sort: LibrarySort, options?: SearchUrlWriteOptions) => void;
}

export function useRevisitMode({
  archiveOrTrash,
  cardOpen,
  empty,
  librarySort,
  reshuffle,
  runBulkAction,
  setSort,
}: UseRevisitModeOptions) {
  const pickedFrom = useRef<LibrarySort | null>(null);
  const openedCard = useRef(false);
  const revisiting = librarySort === "revisit" && !archiveOrTrash;
  useScoped(
    () =>
      Effect.sync(() => {
        if (librarySort !== "revisit") {
          pickedFrom.current = null;
          openedCard.current = false;
        } else if (cardOpen) {
          openedCard.current = true;
        }
      }),
    [cardOpen, librarySort]
  );

  const onSortChange = useCallback(
    (next: LibrarySort) => {
      if (next === "revisit" && librarySort !== "revisit") {
        pickedFrom.current = librarySort;
      }
      setSort(next);
    },
    [librarySort, setSort]
  );

  const exit = useCallback(() => {
    const previous = pickedFrom.current;
    pickedFrom.current = null;
    if (previous !== null && !openedCard.current) {
      window.history.back();
      return;
    }
    setSort(previous ?? "newest", { replace: true });
  }, [setSort]);

  const startOver = useCallback(() => {
    reshuffle({ replace: true });
  }, [reshuffle]);

  const onArchive = useCallback(
    (cardId: string) =>
      Effect.map(
        runBulkAction("archive", [cardId]),
        ({ failedIds }) => failedIds.length === 0
      ),
    [runBulkAction]
  );
  const onUnarchive = useCallback(
    (cardId: string) =>
      Effect.map(
        runBulkAction("unarchive", [cardId], { silent: true }),
        ({ failedIds }) => failedIds.length === 0
      ),
    [runBulkAction]
  );

  let offer: "empty" | "ready" | undefined;
  if (!archiveOrTrash) {
    offer = empty ? "empty" : "ready";
  }

  return {
    exit,
    offer,
    onArchive,
    onSortChange,
    onUnarchive,
    revisiting,
    startOver,
  };
}
