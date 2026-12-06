import { useMutation } from "@tanstack/react-query";
import { api } from "@teak/shared/appApi";
import type { Doc, Id } from "@teak/shared/model";
import { MAX_PINNED_CARDS } from "@teak/shared/pins";
import { useCallback } from "react";
import { appMutation, v1Mutation } from "@/lib/appQueries";
import { cardQueries } from "@/lib/queries/cards";
import {
  addCaptureToSearchQueries,
  applyBulkActionToCard,
  applyBulkUpdate,
  applyCardFieldUpdate,
  cardWithFolderIds,
  updateCardInSearchQueries,
  updateCardsInSearchQueries,
} from "../lib/cardQueryOptimisticUpdates";
import { inPinOrder, withPinnedFirst } from "../lib/pinnedCards";

/**
 * The web app's only bindings of the card mutations. Each carries its
 * optimistic update, so every surface that edits a card (a menu, the dialog,
 * a key, the selection bar, WebMCP) shows the same card before the server
 * answers.
 */

type PinnedCard = Doc<"cards">;

const PINNED = cardQueries.pinned().queryKey;

const createNote = appMutation(api.cards.createCardWithOutcome, {
  optimistic: (client, args) =>
    addCaptureToSearchQueries(client, {
      content: args.content ?? "",
      id: crypto.randomUUID() as Id<"cards">,
      now: Date.now(),
    }),
});

/** Saves text as a note, shown in the library at once (offline too). */
export const useCreateNote = () => useMutation(createNote).mutateAsync;

const updateCardField = appMutation(api.cards.updateCardField, {
  optimistic: applyCardFieldUpdate,
});

export const useUpdateCardField = () =>
  useMutation(updateCardField).mutateAsync;

const bulkUpdateCards = appMutation(api.cards.bulkUpdateCards, {
  optimistic: applyBulkUpdate,
});

export const useBulkUpdateCards = () =>
  useMutation(bulkUpdateCards).mutateAsync;

const permanentDeleteCard = appMutation(api.cards.permanentDeleteCard, {
  optimistic: (client, { id }) => {
    updateCardInSearchQueries(client, id, () => null);
  },
});

export const usePermanentDeleteCard = () =>
  useMutation(permanentDeleteCard).mutateAsync;

const setCardFolders = v1Mutation("setCardFolders", {
  optimistic: (client, { body: { folderIds }, params: { cardId } }) => {
    const now = Date.now();
    updateCardInSearchQueries(client, cardId as Id<"cards">, (card) =>
      cardWithFolderIds(card, folderIds as Id<"folders">[], now)
    );
  },
});

export const useSetCardFolders = () => {
  const { mutateAsync } = useMutation(setCardFolders);
  return useCallback(
    ({ cardId, folderIds }: { cardId: string; folderIds: string[] }) =>
      mutateAsync({ params: { cardId }, body: { folderIds } }),
    [mutateAsync]
  );
};

const addCardsToFolder = v1Mutation("addCardsToFolder", {
  optimistic: (client, { body: { cardIds }, params: { folderId } }) => {
    const now = Date.now();
    updateCardsInSearchQueries(client, new Set(cardIds), (card) =>
      applyBulkActionToCard(card, "addToFolder", [], now, {
        folderId: folderId as Id<"folders">,
      })
    );
  },
});

export const useAddCardsToFolder = () => {
  const { mutateAsync } = useMutation(addCardsToFolder);
  return useCallback(
    ({ cardIds, folderId }: { cardIds: string[]; folderId: string }) =>
      mutateAsync({ params: { folderId }, body: { cardIds } }),
    [mutateAsync]
  );
};

const setCardPinned = appMutation(api.cards.setCardPinned, {
  optimistic: (client, { cardId, pinned }) => {
    const current = client.getQueryData(PINNED);
    let changed: PinnedCard | null = null;
    updateCardInSearchQueries(client, cardId, (card) => {
      changed = pinned
        ? (withPinnedFirst(current ?? [], card)[0] ?? card)
        : { ...card, pinPosition: undefined };
      return changed;
    });
    if (current === undefined) {
      return;
    }
    if (!pinned) {
      client.setQueryData(
        PINNED,
        current.filter((card: PinnedCard) => card._id !== cardId)
      );
      return;
    }
    const card: PinnedCard | null =
      changed ??
      current.find((candidate: PinnedCard) => candidate._id === cardId) ??
      null;
    if (card && current.length < MAX_PINNED_CARDS) {
      client.setQueryData(PINNED, withPinnedFirst(current, card));
    }
  },
});

export const useSetCardPinned = () => useMutation(setCardPinned).mutateAsync;

const reorderPinnedCards = appMutation(api.cards.reorderPinnedCards, {
  optimistic: (client, { cardIds }) => {
    client.setQueryData(PINNED, (current) =>
      current ? inPinOrder(current, cardIds) : current
    );
  },
});

export const useReorderPinnedCards = () =>
  useMutation(reorderPinnedCards).mutateAsync;
