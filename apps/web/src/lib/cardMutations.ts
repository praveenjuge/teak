import type { V1Input, V1Result } from "@teak/api/operations";
import type { SyncEvent } from "@teak/api/sync";
import type { CardType } from "@teak/shared/constants";
import { MAX_PINNED_CARDS } from "@teak/shared/cards/pins";
import { Effect } from "effect";
import { isOptimisticCard } from "@/components/cards/types";
import { sendV1Write, v1Mutation, v1Write } from "@/lib/appQueries";
import { IdempotencyKey } from "@/lib/appApiSession";
import type { AppStore } from "@/lib/appStore";
import { writeTo } from "@/lib/appStore/ui";
import {
  addCaptureToSearchQueries,
  applyBulkActionToCard,
  applyBulkUpdate,
  applyCardFieldUpdate,
  type BulkUpdate,
  type CardField,
  type CardFieldUpdate,
  cardAfterFieldUpdate,
  cardWithFolderIds,
  placeCardInSearchQueries,
  updateCardInSearchQueries,
  updateCardsInSearchQueries,
} from "@/lib/cardQueryOptimisticUpdates";
import { answeredCard, cardCreated, cardWrite } from "@/lib/cardRefresh";
import type { ClientCard } from "@/lib/cardTypes";
import { NEW_CARD_READS } from "@/lib/newCard";
import { offlineCapable } from "@/lib/offlineSync";
import { inPinOrder, withPinnedFirst } from "@/lib/pinnedCards";
import { cardQueries } from "@/lib/queries/cards";
import { ReadKey } from "@/lib/readKeys";
import type { CardsEdit } from "@/lib/waitingEdits";
import { addWaitingNote } from "@/lib/waitingNotes";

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

/** The pinned cards as last read, in order. */
export const cachedPins = (client: AppStore) =>
  client.getQueryData<PinnedList>(PINNED)?.items as ClientCard[] | undefined;

export interface NoteToSave {
  content: string;
  trashedDuplicate?: "report" | "restore";
  type?: CardType;
}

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

const MAYBE_LINK = /^\s*\S+\.\S+\s*$/u;

/** The placeholder each note shows while it saves. */
const notePlaceholders = new WeakMap<NoteToSave, ClientCard>();

export const createNote = v1Write(
  "createCard",
  (note: NoteToSave) => {
    const { content, trashedDuplicate, type } = note;
    const text = { content, ...(type ? { cardType: type } : {}) };
    const saveId = crypto.randomUUID();
    // A link is one card however often it is saved, so only a link can be in
    // Trash already. No one is there to answer that when an offline save
    // syncs, so it restores the card; reporting it would save nothing.
    const isLink = trashedDuplicate !== undefined && MAYBE_LINK.test(content);
    const online = isLink ? { ...text, trashedDuplicate } : text;
    const offline = isLink ? { ...text, trashedDuplicate: "restore" } : text;
    return offlineCapable(
      { event: "CardSaved", payload: { card: offline, saveId } },
      sendV1Write("createCard", {
        body: online,
      } as V1Input<"createCard">).pipe(
        // A note that saved without an answer is then the one that syncs.
        Effect.provideService(IdempotencyKey, isLink ? undefined : saveId),
        Effect.map(savedNote)
      ),
      { cardId: saveId, outcome: "created" } satisfies SavedNote
    ).pipe(
      Effect.tap(({ cardId }) =>
        Effect.sync(() => {
          const placeholder = notePlaceholders.get(note);
          if (cardId === saveId && placeholder) {
            addWaitingNote(placeholder);
          }
        })
      )
    );
  },
  {
    // The new card takes its placeholder's place; the lists don't read again.
    invalidates: cardCreated<NoteToSave, SavedNote>((note, saved) => ({
      cardId: saved?.outcome === "created" ? saved.cardId : undefined,
      keys: NEW_CARD_READS,
      // An offline save's id is its own UUID: nothing to read yet.
      queued: saved !== undefined && isOptimisticCard(saved.cardId),
      replaces: notePlaceholders.get(note)?.id,
    })),
    optimistic: (client, note) => {
      const placeholder = addCaptureToSearchQueries(client, {
        content: note.content,
        id: crypto.randomUUID(),
        now: client.now(),
      });
      if (placeholder) {
        notePlaceholders.set(note, placeholder);
      }
    },
  }
);

const TEXT_EDITS = new Set(["content", "url", "notes", "metadataTitle"]);

const cardFieldWrite = ({
  cardId,
  field,
  tagToRemove,
  task,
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
    case "task":
      return sendV1Write("updateCard", {
        params,
        body: { tasks: task ? [task] : [] },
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

const cardFieldEvent = ({
  cardId,
  field,
  tagToRemove,
  task,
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
    case "task":
      return edited({ tasks: task ? [task] : [] });
    case "addColor":
      return edited({ addColors: [String(value)] });
    case "removeColor":
      return edited({ removeColors: [String(value)] });
    default:
      return TEXT_EDITS.has(field) ? edited({ [field]: value ?? null }) : null;
  }
};

const TRASH_READS = [
  ReadKey.trash,
  ReadKey.cardCount,
  ReadKey.hidden,
  ReadKey.topSites,
  ReadKey.cardLinks,
  ReadKey.folderCards,
];
const TAG_READS = [ReadKey.tags, ReadKey.hidden];
const FOLDER_READS = [ReadKey.folderCards, ReadKey.hidden];
const SHOWN_READS = [ReadKey.hidden, ReadKey.topSites, ReadKey.folderCards];
const TITLE_READS = [ReadKey.cardLinks];

/** The `Reactivity` keys besides the card's own an edit of `field` touches. */
const FIELD_READS: Partial<Record<CardField, readonly string[]>> = {
  archive: SHOWN_READS,
  content: TITLE_READS,
  delete: TRASH_READS,
  isFavorited: [ReadKey.hidden],
  metadataTitle: TITLE_READS,
  removeAiTag: TAG_READS,
  restore: TRASH_READS,
  tags: TAG_READS,
  task: TITLE_READS,
  unarchive: SHOWN_READS,
  url: [ReadKey.cardLinks, ReadKey.topSites],
};

/** What one card edit changes, for the refresh after it lands. */
const fieldWrite = cardWrite((update: CardFieldUpdate, result?: unknown) => ({
  answer: answeredCard(result),
  cardIds: [update.cardId],
  edit: (card, now) => cardAfterFieldUpdate(card, update, now) ?? card,
  keys: FIELD_READS[update.field],
}));

/**
 * Sends one card edit to the `/v1` operation its field names, or journals
 * it when Teak can't be reached (`lib/offlineSync.ts`).
 */
const sendCardField = (
  update: CardFieldUpdate
): Effect.Effect<unknown, unknown> =>
  offlineCapable(cardFieldEvent(update), cardFieldWrite(update), undefined, {
    edit: {
      cardIds: [update.cardId],
      edit: (card, now) => cardAfterFieldUpdate(card, update, now),
    },
  });

export const updateCardField = v1Write("updateCard", sendCardField, {
  invalidates: fieldWrite,
  optimistic: (client, update) => {
    const now = client.now();
    applyCardFieldUpdate(client, update, now);
    // A pinned note's boxes are ticked right in the row.
    if (update.field === "task") {
      updatePinned(client, (cards) =>
        cards.map((card) =>
          card.id === update.cardId
            ? (cardAfterFieldUpdate(card, update, now) ?? card)
            : card
        )
      );
    }
  },
});

const setCardFavorite = v1Write("setCardFavorite", sendCardField, {
  invalidates: fieldWrite,
  optimistic: applyCardFieldUpdate,
});

/** Sends one card edit from code that has the store. */
export const writeCardField = (store: AppStore) => {
  const update = writeTo(store, updateCardField);
  const favorite = writeTo(store, setCardFavorite);
  return (change: CardFieldUpdate) =>
    change.field === "isFavorited" ? favorite(change) : update(change);
};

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

/** The bulk actions the journal can carry, each as one edit of a card. */
const BULK_FIELDS: Partial<Record<BulkUpdate["action"], CardField>> = {
  archive: "archive",
  delete: "delete",
  favorite: "isFavorited",
  restore: "restore",
  unarchive: "unarchive",
  unfavorite: "isFavorited",
};

const bulkEvents = ({ action, cardIds }: BulkUpdate): SyncEvent[] | null => {
  const field = BULK_FIELDS[action];
  return field
    ? cardIds.flatMap(
        (cardId) =>
          cardFieldEvent({ cardId, field, value: action === "favorite" }) ?? []
      )
    : null;
};

const sendBulkNow = (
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

const bulkEdit = ({
  action,
  cardIds,
  folderId,
  fromFolderId,
  tags,
}: BulkUpdate): CardsEdit => ({
  cardIds,
  edit: (card, now) =>
    applyBulkActionToCard(
      card,
      action,
      tags,
      now,
      folderId ? { folderId, fromFolderId } : undefined
    ),
});

const sendBulk = (
  update: BulkUpdate
): Effect.Effect<BulkUpdateResult, unknown> =>
  offlineCapable(
    bulkEvents(update),
    sendBulkNow(update),
    { failedIds: [], updatedIds: [...update.cardIds] },
    { edit: bulkEdit(update) }
  );

const BULK_READS: Partial<Record<BulkUpdate["action"], readonly string[]>> = {
  addTags: TAG_READS,
  addToFolder: FOLDER_READS,
  archive: FIELD_READS.archive,
  delete: TRASH_READS,
  favorite: FIELD_READS.isFavorited,
  moveToFolder: FOLDER_READS,
  removeFromFolder: FOLDER_READS,
  removeTags: TAG_READS,
  restore: TRASH_READS,
  unarchive: FIELD_READS.unarchive,
  unfavorite: FIELD_READS.isFavorited,
};

export const bulkUpdateCards = v1Write("bulkCards", sendBulk, {
  invalidates: cardWrite((update: BulkUpdate) => ({
    ...bulkEdit(update),
    keys: BULK_READS[update.action],
  })),
  optimistic: applyBulkUpdate,
});

export const permanentDeleteCard = v1Write(
  "deleteCard",
  ({ id }: { id: string }) =>
    Effect.asVoid(
      sendV1Write("deleteCard", {
        params: { cardId: id },
        query: { permanent: true },
      })
    ),
  {
    invalidates: cardWrite(({ id }: { id: string }) => ({
      cardIds: [id],
      edit: () => null,
      keys: [ReadKey.trash, ReadKey.hidden],
    })),
    optimistic: (client, { id }) => {
      updateCardInSearchQueries(client, id, () => null);
    },
  }
);

export const setCardFolders = v1Mutation("setCardFolders", {
  invalidates: cardWrite(
    ({
      body: { folderIds },
      params: { cardId },
    }: V1Input<"setCardFolders">) => ({
      cardIds: [cardId],
      edit: (card, now) => cardWithFolderIds(card, folderIds, now),
      keys: FOLDER_READS,
    })
  ),
  optimistic: (client, { body: { folderIds }, params: { cardId } }) => {
    const now = client.now();
    updateCardInSearchQueries(client, cardId, (card) =>
      cardWithFolderIds(card, folderIds, now)
    );
  },
});

export const addCardsToFolder = v1Mutation("addCardsToFolder", {
  invalidates: cardWrite(
    ({
      body: { cardIds },
      params: { folderId },
    }: V1Input<"addCardsToFolder">) => ({
      cardIds,
      edit: (card, now) =>
        applyBulkActionToCard(card, "addToFolder", [], now, { folderId }),
      keys: FOLDER_READS,
    })
  ),
  optimistic: (client, { body: { cardIds }, params: { folderId } }) => {
    const now = client.now();
    updateCardsInSearchQueries(client, new Set(cardIds), (card) =>
      applyBulkActionToCard(card, "addToFolder", [], now, { folderId })
    );
  },
});

export const setCardPinned = v1Write(
  "setCardPinned",
  ({ cardId, pinned }: { cardId: string; pinned: boolean }) =>
    offlineCapable(
      { event: "CardPinSet", payload: { cardId, isPinned: pinned } },
      sendV1Write("setCardPinned", {
        params: { cardId },
        body: { isPinned: pinned },
      }),
      undefined,
      {
        edit: {
          cardIds: [cardId],
          edit: (card) => ({ ...card, isPinned: pinned }),
        },
      }
    ),
  {
    invalidates: cardWrite(
      ({ cardId, pinned }: { cardId: string; pinned: boolean }, result) => ({
        answer: answeredCard(result),
        cardIds: [cardId],
        edit: (card) => ({ ...card, isPinned: pinned }),
      })
    ),
    optimistic: (client, { cardId, pinned }) => {
      const current = cachedPins(client);
      let changed: ClientCard | null = null;
      updateCardInSearchQueries(client, cardId, (card) => {
        changed = { ...card, isPinned: pinned };
        return changed;
      });
      if (current === undefined) {
        return;
      }
      if (!pinned) {
        const unpinned = current.find((card) => card.id === cardId);
        updatePinned(client, (cards) =>
          cards.filter((card) => card.id !== cardId)
        );
        if (unpinned) {
          placeCardInSearchQueries(client, { ...unpinned, isPinned: false });
        }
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

export const reorderPinnedCards = v1Write(
  "reorderPinnedCards",
  ({ cardIds }: { cardIds: string[] }) =>
    Effect.asVoid(sendV1Write("reorderPinnedCards", { body: { cardIds } })),
  {
    invalidates: [cardQueries.pinned().queryKey],
    optimistic: (client, { cardIds }) => {
      updatePinned(client, (cards) => inPinOrder(cards, cardIds));
    },
  }
);

/**
 * A card was opened, for `sort=opened`. Nothing on screen reads it, so it
 * runs at once instead of waiting behind (or holding up) the card's edits.
 */
export const recordCardOpened = v1Mutation("recordCardOpened", {
  invalidates: "none",
  ordered: false,
});

/** A card was kept in Revisit, which nothing on screen reads either. */
export const recordCardRevisited = v1Mutation("recordCardRevisited", {
  invalidates: "none",
  ordered: false,
});
