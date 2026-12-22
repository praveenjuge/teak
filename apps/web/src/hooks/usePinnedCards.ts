import { skipToken, useQuery } from "@/lib/appStore";
import type { ClientCard } from "@/lib/cardTypes";
import { cardQueries } from "@/lib/queries/cards";
import type { LibraryView } from "../lib/libraryViews";
import { showsPinnedStrip } from "../lib/pinnedCards";

type PinnedCard = ClientCard;

export function usePinnedCards(enabled = true): PinnedCard[] | undefined {
  return useQuery(cardQueries.pinned(enabled ? {} : skipToken)).data;
}

export function usePinnedStrip({
  addToFolderId,
  folderId,
  queryArgs,
  view = "all",
}: {
  addToFolderId?: string;
  folderId?: string;
  queryArgs: Parameters<typeof showsPinnedStrip>[0]["queryArgs"];
  view?: LibraryView;
}) {
  const shown = showsPinnedStrip({
    isAddingToFolder: Boolean(addToFolderId),
    isFolderView: Boolean(folderId),
    queryArgs,
    view,
  });
  const pinned = usePinnedCards();
  return { cards: shown ? (pinned ?? EMPTY) : EMPTY, shown };
}

const EMPTY: PinnedCard[] = [];
