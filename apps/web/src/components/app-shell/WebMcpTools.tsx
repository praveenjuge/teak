import { useMutation } from "@tanstack/react-query";
import { useEffect } from "react";
import { useBulkUpdateCards, useSetCardPinned } from "@/hooks/useCardMutations";
import { callV1 } from "@/lib/appApi";
import { v1ErrorData, v1Mutation } from "@/lib/appQueries";
import { libraryQuery } from "@/lib/librarySearch";
import { getModelContext } from "@/lib/webmcpContext";

/** A card by its ID, in Trash or not, or null when there's none. */
const readCard = async (cardId: string) => {
  try {
    return await callV1("getCard", {
      params: { cardId: cardId.trim() },
      query: { includeTrashed: true },
    });
  } catch (error) {
    const code = v1ErrorData(error)?.code;
    if (code === "NOT_FOUND" || code === "INVALID_INPUT") {
      return null;
    }
    throw error;
  }
};

export function WebMcpTools() {
  // The app's own bindings, so a change an agent makes shows at once, as the
  // same change made by hand does. A pin from WebMCP sends no
  // `card_pin_toggled`: the event catalog has no source for it.
  const bulkUpdateCards = useBulkUpdateCards();
  const setCardPinned = useSetCardPinned();
  // A write, so the library reads again and shows the new card.
  const createCard = useMutation(v1Mutation("createCard")).mutateAsync;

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
          searchCards: async ({ limit, ...args }) =>
            (
              await callV1("listLibraryCards", {
                query: {
                  ...libraryQuery(args),
                  ...(limit === undefined ? {} : { limit }),
                },
              })
            ).items,
          getCard: readCard,
          createCard: async ({ type, ...args }) =>
            (await createCard({ body: { ...args, cardType: type } })).cardId,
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
          setCardPinned: async ({ cardId, pinned }) => {
            await setCardPinned({ cardId, pinned });
            return null;
          },
        },
        { signal: controller.signal }
      );
    };
    register().catch(() => controller.abort());
    return () => controller.abort();
  }, [bulkUpdateCards, createCard, setCardPinned]);

  return null;
}
