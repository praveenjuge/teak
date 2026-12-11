import type { V1Input, V1Result } from "@teak/api/operations";
import type { SyncEvent } from "@teak/api/sync";
import type { CardType } from "@teak/shared/constants";
import { MAX_PINNED_CARDS } from "@teak/shared/pins";
import { Effect } from "effect";
import { useCallback } from "react";
import { sendV1Write, v1Mutation, v1Write } from "@/lib/appQueries";
import { type AppStore, useMutation } from "@/lib/appStore";
import type { ClientCard } from "@/lib/cardTypes";
import { offlineCapable } from "@/lib/offlineSync";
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
  client: AppStore,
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

const pinnedCards = (client: AppStore) =>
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
  ({ content, trashedDuplicate, type }: NoteToSave) => {
    const body = {
      content,
      ...(type ? { cardType: type } : {}),
      ...(trashedDuplicate ? { trashedDuplicate } : {}),
    };
    const saveId = crypto.randomUUID();
    // Offline, the save waits in the journal; it has no card id yet. A
    // failed attempt isn't journaled: the card may have been saved.
    return offlineCapable(
      { event: "CardSaved", payload: { card: body, saveId } },
      sendV1Write("createCard", { body } as V1Input<"createCard">).pipe(
        Effect.map(savedNote)
      ),
      { cardId: saveId, outcome: "created" } satisfies SavedNote,
      { whenUnreachable: false }
    );
  },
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
export const useCreateNote = () => useMutation(createNote).run;

const TEXT_EDITS = new Set(["content", "url", "notes", "metadataTitle"]);

/** One card edit as the `/v1` write its field names. */
const cardFieldWrite = ({
  cardId,
  field,
  tagToRemove,
  value,
}: CardFieldUpdate): Effect.Effect<unknown, unknown> => {
  const params = { cardId };
  switch (field) {
    case "isFavorited":
      return sendV1Write("setCardFavorite", {
        params,
        body: { isFavorited: value === true },
      });
    case "delete":
      return sendV1Write("deleteCard", { params });
    case "restore":
      return sendV1Write("restoreCard", { params });
    case "done":
      return sendV1Write("markCardDone", { params });
    case "undone":
      return sendV1Write("unmarkCardDone", { params });
    case "archive":
    case "unarchive":
      return sendV1Write("updateCard", {
        params,
        body: { isArchived: field === "archive" },
      });
    case "tags":
      return sendV1Write("updateCard", {
        params,
        body: { tags: Array.isArray(value) ? value : [] },
      });
    case "removeAiTag":
      return sendV1Write("updateCard", {
        params,
        body: { removeAiTags: tagToRemove ? [tagToRemove] : [] },
      });
    case "addColor":
    case "removeColor":
      return sendV1Write("updateCard", {
        params,
        body:
          field === "addColor"
            ? { addColors: [String(value)] }
            : { removeColors: [String(value)] },
      });
    default:
      if (!TEXT_EDITS.has(field)) {
        return Effect.die(new Error(`A card's ${field} can't be edited`));
      }
      return sendV1Write("updateCard", {
        params,
        body: { [field]: value ?? null } as V1Input<"updateCard">["body"],
      });
  }
};

/** A card edit as the journal's event, when it can wait offline. */
const cardFieldEvent = ({
  cardId,
  field,
  tagToRemove,
  value,
}: CardFieldUpdate): SyncEvent | null => {
  const edited = (changes: Record<string, unknown>): SyncEvent => ({
    event: "CardEdited",
    payload: { cardId, changes },
  });
  switch (field) {
    case "isFavorited":
      return {
        event: "CardFavoriteSet",
        payload: { cardId, isFavorited: value === true },
      };
    case "delete":
      return { event: "CardTrashed", payload: { cardId } };
    case "restore":
      return { event: "CardRestored", payload: { cardId } };
    case "archive":
    case "unarchive":
      return edited({ isArchived: field === "archive" });
    case "tags":
      return edited({ tags: Array.isArray(value) ? value : [] });
    case "removeAiTag":
      return edited({ removeAiTags: tagToRemove ? [tagToRemove] : [] });
    case "addColor":
      return edited({ addColors: [String(value)] });
    case "removeColor":
      return edited({ removeColors: [String(value)] });
    default:
      return TEXT_EDITS.has(field) ? edited({ [field]: value ?? null }) : null;
  }
};

/**
 * Sends one card edit to the `/v1` operation its field names, or journals
 * it when Teak can't be reached (`lib/offlineSync.ts`).
 */
const sendCardField = (update: CardFieldUpdate): Effect.Effect<void, unknown> =>
  offlineCapable(
    cardFieldEvent(update),
    Effect.asVoid(cardFieldWrite(update)),
    undefined
  );

const updateCardField = v1Write("updateCard", sendCardField, {
  optimistic: applyCardFieldUpdate,
});

const setCardFavorite = v1Write("setCardFavorite", sendCardField, {
  invalidates: "card-state",
  optimistic: applyCardFieldUpdate,
});

export const useUpdateCardField = () => {
  const update = useMutation(updateCardField).run;
  const favorite = useMutation(setCardFavorite).run;
  return useCallback(
    (change: CardFieldUpdate) =>
      change.field === "isFavorited" ? favorite(change) : update(change),
    [favorite, update]
  );
};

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

const sendBulk = (
  update: BulkUpdate
): Effect.Effect<BulkUpdateResult, unknown> =>
  sendV1Write("bulkCards", {
    body: {
      operation: BULK_OPERATIONS[update.action],
      items: update.cardIds.map((cardId) => bulkItem(update, cardId)),
    },
  }).pipe(
    Effect.map((answer) => ({
      failedIds: answer.failedIds,
      updatedIds: answer.results.flatMap((result) =>
        result.status === "success" && typeof result.cardId === "string"
          ? [result.cardId]
          : []
      ),
    }))
  );

const bulkUpdateCards = v1Write("bulkCards", sendBulk, {
  optimistic: applyBulkUpdate,
});

export const useBulkUpdateCards = () => useMutation(bulkUpdateCards).run;

const permanentDeleteCard = v1Write(
  "deleteCard",
  ({ id }: { id: string }) =>
    Effect.asVoid(
      sendV1Write("deleteCard", {
        params: { cardId: id },
        query: { permanent: true },
      })
    ),
  {
    optimistic: (client, { id }) => {
      updateCardInSearchQueries(client, id, () => null);
    },
  }
);

export const usePermanentDeleteCard = () =>
  useMutation(permanentDeleteCard).run;

const setCardFolders = v1Mutation("setCardFolders", {
  optimistic: (client, { body: { folderIds }, params: { cardId } }) => {
    const now = Date.now();
    updateCardInSearchQueries(client, cardId, (card) =>
      cardWithFolderIds(card, folderIds, now)
    );
  },
});

export const useSetCardFolders = () => {
  const { run } = useMutation(setCardFolders);
  return useCallback(
    ({ cardId, folderIds }: { cardId: string; folderIds: string[] }) =>
      run({ params: { cardId }, body: { folderIds } }),
    [run]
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
  const { run } = useMutation(addCardsToFolder);
  return useCallback(
    ({ cardIds, folderId }: { cardIds: string[]; folderId: string }) =>
      run({ params: { folderId }, body: { cardIds } }),
    [run]
  );
};

const setCardPinned = v1Write(
  "setCardPinned",
  ({ cardId, pinned }: { cardId: string; pinned: boolean }) =>
    offlineCapable(
      { event: "CardPinSet", payload: { cardId, isPinned: pinned } },
      Effect.asVoid(
        sendV1Write("setCardPinned", {
          params: { cardId },
          body: { isPinned: pinned },
        })
      ),
      undefined
    ),
  {
    invalidates: "card-state",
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

export const useSetCardPinned = () => useMutation(setCardPinned).run;

const reorderPinnedCards = v1Write(
  "reorderPinnedCards",
  ({ cardIds }: { cardIds: string[] }) =>
    Effect.asVoid(sendV1Write("reorderPinnedCards", { body: { cardIds } })),
  {
    invalidates: "card-state",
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

export const useReorderPinnedCards = () => useMutation(reorderPinnedCards).run;
