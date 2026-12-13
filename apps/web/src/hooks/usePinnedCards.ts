import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { Effect } from "effect";
import { useCallback } from "react";
import { toast } from "@/components/ui/toast";
import { skipToken, useQuery } from "@/lib/appStore";
import type { ClientCard } from "@/lib/cardTypes";
import { cardQueries } from "@/lib/queries/cards";
import { fire } from "@/lib/scoped";
import type { LibraryView } from "../lib/libraryViews";
import { showsPinnedStrip } from "../lib/pinnedCards";
import { useReorderPinnedCards } from "./useCardMutations";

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
  const t = useTranslations("hooks.pinnedCards");
  const shown = showsPinnedStrip({
    isAddingToFolder: Boolean(addToFolderId),
    isFolderView: Boolean(folderId),
    queryArgs,
    view,
  });
  const pinned = usePinnedCards();
  const reorderPinnedCards = useReorderPinnedCards();
  const reorderPins = useCallback(
    (cardIds: string[]) =>
      fire(
        reorderPinnedCards({ cardIds }).pipe(
          Effect.match({
            onFailure: (error) => {
              captureClientException(error, {
                operation: "card.reorder_pins",
              });
              toast.error(t("failed.reorder"));
            },
            onSuccess: () => {
              captureEvent("card_pins_reordered", {
                count: cardIds.length,
                source: "strip",
              });
            },
          })
        )
      ),
    [reorderPinnedCards, t]
  );
  return {
    shown,
    strip: { cards: shown ? (pinned ?? EMPTY) : EMPTY, onReorder: reorderPins },
  };
}

const EMPTY: PinnedCard[] = [];
