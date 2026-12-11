import type { Id } from "@teak/api/appApi/model";
import { skipToken, useQuery } from "@/lib/appStore";
import { cardQueries } from "@/lib/queries/cards";
import type { LibraryView } from "../lib/libraryViews";

export function useViewHasHiddenCards({
  asks,
  folderId,
  view,
}: {
  asks: boolean;
  folderId?: Id<"folders">;
  view?: LibraryView;
}): boolean {
  const args = folderId ? { folderId } : { view: view ?? "all" };
  return (
    useQuery(cardQueries.viewHasHiddenCards(asks ? args : skipToken)).data ===
    true
  );
}
