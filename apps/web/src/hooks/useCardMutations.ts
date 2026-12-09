import { type QueryClient, useMutation } from "@tanstack/react-query";
import type { CardType } from "@teak/shared/constants";
import { MAX_PINNED_CARDS } from "@teak/shared/pins";
import type { V1Input, V1Result } from "@teak/shared/publicApiOperations";
import { useCallback } from "react";
import { sendV1Write, v1Mutation, v1Write } from "@/lib/appQueries";
import type { ClientCard } from "@/lib/cardTypes";
import { cardQueries } from "@/lib/queries/cards";
import {
  addCaptureToSearchQueries,
  applyBulkActionToCard,
  applyBulkUpdate,
  applyCardFieldUpdate,
  type BulkUpdate,
  type CardFieldUpdate,
  cardWithFolderIds,
  updateCardInSearchQueries,
  updateCardsInSearchQueries,
} from "../lib/cardQueryOptimisticUpdates";
import { inPinOrder, withPinnedFirst } from "../lib/pinnedCards";

/**
 * The web app's only bindings of the card writes. Each carries its
 * optimistic update, so every surface that edits a card (a menu, the dialog,
 * a key, the selection bar, WebMCP) shows the same card before the server
 * answers.
 */

type PinnedList = V1Result<"listCards">;

const PINNED = cardQueries.pinned().queryKey;

/** The pinned row as cached: `GET /v1/cards?pinned=true`'s answer. */
const updatePinned = (
  client: QueryClient,
  update: (cards: ClientCard[]) => ClientCard[]
) => {
  client.setQueryData<PinnedList>(PINNED, (current) =>
    current
      ? {
          ...current,
          items: update(current.items as ClientCard[]) as PinnedList["items"],
        }
      : current
  );
};

const pinnedCards = (client: QueryClient) =>
  client.getQueryData<PinnedList>(PINNED)?.items as ClientCard[] | undefined;

/** A note or link saved from the composer. */
export interface NoteToSave {
  content: string;
  trashedDuplicate?: "report" | "restore";
  type?: CardType;
}

/** How a save went: a new card, a card saved again, or one in Trash. */
export interface SavedNote {
  cardId: string;
  outcome: "created" | "inTrash" | "resaved";
  wasArchived?: true;
  wasTrashed?: true;
}

const savedNote = (answer: V1Result<"createCard">): SavedNote => {
  let outcome: SavedNote["outcome"] = "created";
  if (answer.status === "inTrash") {
    outcome = "inTrash";
  } else if (answer.resaved) {
    outcome = "resaved";
  }
  return {
    cardId: answer.cardId,
    outcome,
    ...(answer.wasArchived ? { wasArchived: true } : {}),
    ...(answer.wasTrashed ? { wasTrashed: true } : {}),
  };
};

const createNote = v1Write(
  "createCard",
  async ({ content, trashedDuplicate, type }: NoteToSave) =>
    savedNote(
      await sendV1Write("createCard", {
        body: {
          content,
          ...(type ? { cardType: type } : {}),
          ...(trashedDuplicate ? { trashedDuplicate } : {}),
        },
      } as V1Input<"createCard">)
    ),
  {
    optimistic: (client, { content }) =>
      addCaptureToSearchQueries(client, {
        content,
        id: crypto.randomUUID(),
        now: Date.now(),
      }),
  }
);

/** Saves text as a note, shown in the library at once (offline too). */
export const useCreateNote = () => useMutation(createNote).mutateAsync;

const TEXT_EDITS = new Set(["content", "url", "notes", "metadataTitle"]);

/** Sends one card edit to the `/v1` operation its field names. */
const sendCardField = async ({
  cardId,
  field,
  tagToRemove,
  value,
}: CardFieldUpdate): Promise<void> => {
  const params = { cardId };
  switch (field) {
    case "isFavorited":
      await sendV1Write("setCardFavorite", {
        params,
        body: { isFavorited: value === true },
      });
      return;
    case "delete":
      await sendV1Write("deleteCard", { params });
      return;
    case "restore":
      await sendV1Write("restoreCard", { params });
      return;
    case "done":
      await sendV1Write("markCardDone", { params });
      return;
    case "undone":
      await sendV1Write("unmarkCardDone", { params });
      return;
    case "archive":
    case "unarchive":
      await sendV1Write("updateCard", {
        params,
        body: { isArchived: field === "archive" },
      });
      return;
    case "tags":
      await sendV1Write("updateCard", {
        params,
        body: { tags: Array.isArray(value) ? value : [] },
      });
      return;
    case "removeAiTag":
      await sendV1Write("updateCard", {
        params,
        body: { removeAiTags: tagToRemove ? [tagToRemove] : [] },
      });
      return;
    case "addColor":
    case "removeColor":
      await sendV1Write("updateCard", {
        params,
        body:
          field === "addColor"
            ? { addColors: [String(value)] }
            : { removeColors: [String(value)] },
      });
      return;
    default:
      if (!TEXT_EDITS.has(field)) {
        throw new Error(`A card's ${field} can't be edited`);
      }
      await sendV1Write("updateCard", {
        params,
        body: { [field]: value ?? null } as V1Input<"updateCard">["body"],
      });
  }
};

const updateCardField = v1Write("updateCard", sendCardField, {
  optimistic: applyCardFieldUpdate,
});

export const useUpdateCardField = () =>
  useMutation(updateCardField).mutateAsync;

/** What a bulk action did: the cards it changed and the ones it couldn't. */
export interface BulkUpdateResult {
  failedIds: string[];
  updatedIds: string[];
}

const BULK_OPERATIONS = {
  favorite: "favorite",
  unfavorite: "favorite",
  archive: "archive",
  unarchive: "unarchive",
  delete: "delete",
  restore: "restore",
  addTags: "addTags",
  removeTags: "removeTags",
  addToFolder: "addToFolder",
  removeFromFolder: "removeFromFolder",
  moveToFolder: "moveToFolder",
} as const;

const bulkItem = (
  { action, folderId, fromFolderId, tags }: BulkUpdate,
  cardId: string
): Record<string, unknown> => {
  switch (action) {
    case "favorite":
    case "unfavorite":
      return { cardId, isFavorited: action === "favorite" };
    case "addTags":
    case "removeTags":
      return { cardId, tags: tags ?? [] };
    case "addToFolder":
    case "removeFromFolder":
      return { cardId, folderId };
    case "moveToFolder":
      return { cardId, folderId, ...(fromFolderId ? { fromFolderId } : {}) };
    default:
      return { cardId };
  }
};

const sendBulk = async (update: BulkUpdate): Promise<BulkUpdateResult> => {
  const answer = await sendV1Write("bulkCards", {
    body: {
      operation: BULK_OPERATIONS[update.action],
      items: update.cardIds.map((cardId) => bulkItem(update, cardId)),
    },
  });
  return {
    failedIds: answer.failedIds,
    updatedIds: answer.results.flatMap((result) =>
      result.status === "success" && typeof result.cardId === "string"
        ? [result.cardId]
        : []
    ),
  };
};

const bulkUpdateCards = v1Write("bulkCards", sendBulk, {
  optimistic: applyBulkUpdate,
});

export const useBulkUpdateCards = () =>
  useMutation(bulkUpdateCards).mutateAsync;

const permanentDeleteCard = v1Write(
  "deleteCard",
  async ({ id }: { id: string }) => {
    await sendV1Write("deleteCard", {
      params: { cardId: id },
      query: { permanent: true },
    });
  },
  {
    optimistic: (client, { id }) => {
      updateCardInSearchQueries(client, id, () => null);
    },
  }
);

export const usePermanentDeleteCard = () =>
  useMutation(permanentDeleteCard).mutateAsync;

const setCardFolders = v1Mutation("setCardFolders", {
  optimistic: (client, { body: { folderIds }, params: { cardId } }) => {
    const now = Date.now();
    updateCardInSearchQueries(client, cardId, (card) =>
      cardWithFolderIds(card, folderIds, now)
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
      applyBulkActionToCard(card, "addToFolder", [], now, { folderId })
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

const setCardPinned = v1Write(
  "setCardPinned",
  async ({ cardId, pinned }: { cardId: string; pinned: boolean }) => {
    await sendV1Write("setCardPinned", {
      params: { cardId },
      body: { isPinned: pinned },
    });
  },
  {
    optimistic: (client, { cardId, pinned }) => {
      const current = pinnedCards(client);
      let changed: ClientCard | null = null;
      updateCardInSearchQueries(client, cardId, (card) => {
        changed = { ...card, isPinned: pinned };
        return changed;
      });
      if (current === undefined) {
        return;
      }
      if (!pinned) {
        updatePinned(client, (cards) =>
          cards.filter((card) => card.id !== cardId)
        );
        return;
      }
      const card: ClientCard | null =
        changed ?? current.find((candidate) => candidate.id === cardId) ?? null;
      if (card && current.length < MAX_PINNED_CARDS) {
        updatePinned(client, (cards) => withPinnedFirst(cards, card));
      }
    },
  }
);

export const useSetCardPinned = () => useMutation(setCardPinned).mutateAsync;

const reorderPinnedCards = v1Write(
  "reorderPinnedCards",
  async ({ cardIds }: { cardIds: string[] }) => {
    await sendV1Write("reorderPinnedCards", { body: { cardIds } });
  },
  {
    optimistic: (client, { cardIds }) => {
      updatePinned(client, (cards) => inPinOrder(cards, cardIds));
    },
  }
);

/**
 * A card was opened, for `sort=opened`. Nothing on screen reads it, so it
 * runs at once instead of waiting behind (or holding up) the card's edits.
 */
const recordCardOpened = v1Mutation("recordCardOpened", {
  invalidates: "none",
  ordered: false,
});

export const useRecordCardOpened = () => useMutation(recordCardOpened).mutate;

export const useReorderPinnedCards = () =>
  useMutation(reorderPinnedCards).mutateAsync;
