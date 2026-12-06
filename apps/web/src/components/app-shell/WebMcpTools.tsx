import { useMutation } from "@tanstack/react-query";
import { api } from "@teak/shared/appApi";
import { useEffect } from "react";
import { useBulkUpdateCards, useSetCardPinned } from "@/hooks/useCardMutations";
import { callAppFunction } from "@/lib/appApi";
import { appMutation } from "@/lib/appQueries";
import { getModelContext } from "@/lib/webmcpContext";

export function WebMcpTools() {
  // The app's own bindings, so a change an agent makes shows at once, as the
  // same change made by hand does. A pin from WebMCP sends no
  // `card_pin_toggled`: the event catalog has no source for it.
  const bulkUpdateCards = useBulkUpdateCards();
  const setCardPinned = useSetCardPinned();
  // A write, so the library reads again and shows the new card.
  const createCard = useMutation(appMutation(api.cards.createCard)).mutateAsync;

  useEffect(() => {
    const modelContext = getModelContext();
    if (!modelContext) {
      return;
    }
    const controller = new AbortController();
    // Only a browser with WebMCP downloads the tools.
    const register = async () => {
      const { registerTeakWebMcpTools } = await import("@/lib/webmcp");
      if (controller.signal.aborted) {
        return;
      }
      await registerTeakWebMcpTools(
        modelContext,
        {
          searchCards: (args) => callAppFunction(api.cards.searchCards, args),
          getCard: (cardId) =>
            callAppFunction(api.cards.getCardByUrlId, { id: cardId }),
          createCard: (args) => createCard({ ...args, source: "web" }),
          editCardTags: ({ action, cardId, tags }) =>
            bulkUpdateCards({ action, cardIds: [cardId], tags }),
          setCardFavorite: async ({ cardId, favorited }) => {
            const { failedIds } = await bulkUpdateCards({
              action: favorited ? "favorite" : "unfavorite",
              cardIds: [cardId],
            });
            if (failedIds.length > 0) {
              throw new Error("Card not found");
            }
            return null;
          },
          setCardPinned: ({ cardId, pinned }) =>
            setCardPinned({ cardId, pinned }),
        },
        { signal: controller.signal }
      );
    };
    register().catch(() => controller.abort());
    return () => controller.abort();
  }, [bulkUpdateCards, createCard, setCardPinned]);

  return null;
}
