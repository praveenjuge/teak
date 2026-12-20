import { Effect } from "effect";
import { gridView, reportFirstGridPage } from "@/lib/gridTiming";
import type { LibraryView } from "@/lib/libraryViews";
import { useScoped } from "@/lib/scoped";

/**
 * Sends `grid_first_page_shown` once this page load's first grid page is on
 * screen (`lib/gridTiming.ts`).
 */
export function useFirstGridPageTiming({
  cardCount,
  inFolder,
  loaded,
  searching,
  view,
}: {
  cardCount: number;
  inFolder: boolean;
  loaded: boolean;
  searching: boolean;
  view: LibraryView | undefined;
}) {
  useScoped(
    () =>
      loaded
        ? reportFirstGridPage({
            cardCount,
            view: gridView({ inFolder, searching, view }),
          })
        : Effect.void,
    [cardCount, inFolder, loaded, searching, view]
  );
}
