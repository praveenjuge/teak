import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { combineSearchQueries, filterLocalCards } from "@teak/shared";
import type { BulkCardAction } from "@teak/shared/bulkCardActions";
import type { ColorHueBucket, VisualStyle } from "@teak/shared/constants";
import { isHiddenTagList, normalizeTagList } from "@teak/shared/tags";
import { extractUrlFromContent } from "@teak/shared/utils/linkDetection";
import { urlKey } from "@teak/shared/utils/urlKey";
import type { PageParam, V1Page } from "./appQueries";
import { APP_QUERY_ROOT } from "./appQueryClient";
import { findTag, tagsWithAdded, tagsWithout } from "./cardTags";
import type { ClientCard } from "./cardTypes";
import type { LibraryQuery } from "./librarySearch";
import { editPaletteColors } from "./paletteColors";

/** Whether a card the server listed for `query` still belongs in it. */
export function cardMatchesSearchQuery(
  card: ClientCard,
  query: LibraryQuery
): boolean {
  if (query.excludePinned && card.isPinned) {
    return false;
  }
  const isSmartFolder = query.folderQuery !== undefined;
  if (
    query.folder &&
    !isSmartFolder &&
    !(card.folderIds ?? []).includes(query.folder)
  ) {
    return false;
  }
  const searchTerms = isSmartFolder
    ? combineSearchQueries(query.folderQuery ?? "", query.q ?? "")
    : query.q;
  if (searchTerms === null) {
    return false;
  }
  return (
    filterLocalCards([card], {
      createdAtRange:
        query.savedFrom !== undefined || query.savedTo !== undefined
          ? {
              start: query.savedFrom ?? 0,
              end: query.savedTo ?? Number.MAX_SAFE_INTEGER,
            }
          : undefined,
      favoritesOnly: query.favorited,
      hexFilters: query.hex,
      hueFilters: query.hue as ColorHueBucket[] | undefined,
      searchTerms,
      showArchivedOnly: query.archived === "only",
      showTrashOnly: query.trashed,
      styleFilters: query.style as VisualStyle[] | undefined,
      tag: query.tag,
      // Every card here came back from the server for this search, so a
      // match on text the client lacks (a PDF's text, a meaning match)
      // still holds.
      textMatchedByServer: true,
      types: query.type,
    }).length === 1
  );
}

type CardPages = InfiniteData<V1Page<ClientCard>, PageParam>;

const SEARCH = [APP_QUERY_ROOT, "listLibraryCards"] as const;

/** Each cached library read with the search it was read with. */
const searchesIn = (client: QueryClient) =>
  client
    .getQueriesData<CardPages>({ queryKey: SEARCH })
    .flatMap(([queryKey, data]) =>
      Array.isArray(data?.pages)
        ? [
            {
              query: ((queryKey[2] as { query?: LibraryQuery }).query ??
                {}) as LibraryQuery,
              data: data as CardPages,
              queryKey,
            },
          ]
        : []
    );

/**
 * The card as the library lists hold it now, with every optimistic update
 * applied, or null when none holds it. A key pressed again before the grid
 * draws the first press's change reads this, not the card it last drew.
 */
export function cachedCard(
  client: QueryClient,
  cardId: string
): ClientCard | null {
  for (const { data } of searchesIn(client)) {
    for (const page of data.pages) {
      const card = page.items.find((item) => item.id === cardId);
      if (card) {
        return card;
      }
    }
  }
  return null;
}

export function updateCardInSearchQueries(
  client: QueryClient,
  cardId: string,
  updater: (card: ClientCard) => ClientCard | null
) {
  let updatedCard: ClientCard | null | undefined;
  updateCardsInSearchQueries(client, new Set([cardId]), (card) => {
    const nextCard = updater(card);
    updatedCard ??= nextCard;
    return nextCard;
  });
  return updatedCard;
}

export function updateCardsInSearchQueries(
  client: QueryClient,
  cardIds: ReadonlySet<string>,
  updater: (card: ClientCard) => ClientCard | null
) {
  const updateCards = (
    cards: ClientCard[],
    query: LibraryQuery
  ): ClientCard[] =>
    cards
      .map((card) => (cardIds.has(card.id) ? updater(card) : card))
      .filter((card): card is ClientCard => card !== null)
      .filter((card) => cardMatchesSearchQuery(card, query));

  for (const { query, data, queryKey } of searchesIn(client)) {
    client.setQueryData<CardPages>(queryKey, {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        items: updateCards(page.items, query),
      })),
    });
  }

  updateCardsInDetailQueries(client, cardIds, updater);
}

/**
 * The open card dialog and the tag dialog read their card on their own, so a
 * quick second edit there (a tag, a favorite) builds on the first instead of
 * the stale card.
 * A card the update removes stays as it was: the dialog decides when it
 * closes, not a list.
 */
function updateCardsInDetailQueries(
  client: QueryClient,
  cardIds: ReadonlySet<string>,
  updater: (card: ClientCard) => ClientCard | null
) {
  for (const [queryKey, value] of client.getQueriesData<ClientCard | null>({
    queryKey: [APP_QUERY_ROOT, "getCard"],
  })) {
    if (!(value && cardIds.has(value.id))) {
      continue;
    }
    const nextCard = updater(value);
    if (nextCard) {
      client.setQueryData(queryKey, { ...value, ...nextCard });
    }
  }
}

/** A card edit, as the dialog, a menu or a key makes it. */
export type CardField =
  | "addColor"
  | "aiSummary"
  | "archive"
  | "content"
  | "delete"
  | "done"
  | "isFavorited"
  | "metadataTitle"
  | "notes"
  | "removeAiTag"
  | "removeColor"
  | "restore"
  | "tags"
  | "unarchive"
  | "undone"
  | "url";

type FolderAction = Extract<
  BulkCardAction,
  "addToFolder" | "removeFromFolder" | "moveToFolder"
>;

/** One edit to a card's field, as a bulk action makes it on the server. */
export interface CardFieldEdit {
  field: CardField;
  tagToRemove?: string;
  value?: boolean | string | string[] | null;
}

/** A card edit sent for one card. */
export interface CardFieldUpdate extends CardFieldEdit {
  cardId: string;
}

const TEXT_FIELDS = new Set<CardField>([
  "aiSummary",
  "content",
  "metadataTitle",
  "notes",
  "url",
]);

/**
 * The card as the edit will leave it, or `null` for a field the client
 * leaves to the server. A change the server skips (deleting a card already
 * in Trash) keeps the card as it is.
 */
export function cardAfterFieldUpdate(
  card: ClientCard,
  { field, value, tagToRemove }: CardFieldEdit,
  now: number
): ClientCard | null {
  switch (field) {
    case "isFavorited":
      return {
        ...card,
        isFavorited: typeof value === "boolean" ? value : !card.isFavorited,
        updatedAt: now,
      };
    case "delete":
      return card.isDeleted
        ? card
        : { ...card, isDeleted: true, isPinned: false, updatedAt: now };
    case "restore":
      return card.isDeleted
        ? { ...card, isDeleted: false, updatedAt: now }
        : card;
    case "archive":
      return card.isArchived
        ? card
        : {
            ...card,
            isArchived: true,
            archivedAt: now,
            isPinned: false,
            updatedAt: now,
          };
    case "unarchive":
      return card.isArchived
        ? { ...card, isArchived: false, archivedAt: null, updatedAt: now }
        : card;
    case "done":
    case "undone":
      return card.type === "link"
        ? {
            ...card,
            completedAt: field === "done" ? (card.completedAt ?? now) : null,
            updatedAt: now,
          }
        : card;
    case "tags": {
      const tags = Array.isArray(value) ? normalizeTagList(value) : [];
      return {
        ...card,
        tags,
        isHidden: isHiddenTagList(tags),
        updatedAt: now,
      };
    }
    case "removeAiTag":
      return tagToRemove
        ? {
            ...card,
            aiTags: card.aiTags.filter((tag) => tag !== tagToRemove),
            updatedAt: now,
          }
        : null;
    case "addColor":
    case "removeColor":
      return typeof value === "string"
        ? {
            ...card,
            colors: editPaletteColors(card.colors, field, value),
            updatedAt: now,
          }
        : null;
    default:
      if (!TEXT_FIELDS.has(field)) {
        return null;
      }
      return {
        ...card,
        [field]: typeof value === "string" ? value.trim() || null : value,
        ...(field === "metadataTitle" ? { metadataTitleEdited: true } : {}),
        updatedAt: now,
      };
  }
}

/**
 * The edits a bulk action makes to one card, as the server's
 * `applyCardAction` makes them, for any action but a folder one.
 */
export function bulkActionEdits(
  card: ClientCard,
  action: Exclude<BulkCardAction, FolderAction>,
  tags: readonly string[] = []
): CardFieldEdit[] {
  switch (action) {
    case "favorite":
    case "unfavorite": {
      const isFavorited = action === "favorite";
      return card.isFavorited === isFavorited
        ? []
        : [{ field: "isFavorited", value: isFavorited }];
    }
    case "archive":
    case "unarchive":
    case "delete":
    case "restore":
      return [{ field: action }];
    case "addTags": {
      const next = tagsWithAdded(card.tags, tags);
      return next.length === card.tags.length
        ? []
        : [{ field: "tags", value: next }];
    }
    case "removeTags": {
      const kept = tagsWithout(card.tags, tags);
      const edits: CardFieldEdit[] =
        kept.length === card.tags.length
          ? []
          : [{ field: "tags", value: kept }];
      for (const aiTag of card.aiTags) {
        if (findTag(tags, aiTag)) {
          edits.push({ field: "removeAiTag", tagToRemove: aiTag });
        }
      }
      return edits;
    }
    default:
      return [];
  }
}

/** The card in exactly these folders. */
export function cardWithFolderIds(
  card: ClientCard,
  folderIds: readonly string[],
  now: number
): ClientCard {
  const current = card.folderIds ?? [];
  if (
    folderIds.length === current.length &&
    folderIds.every((id, index) => id === current[index])
  ) {
    return card;
  }
  return { ...card, folderIds: [...folderIds], updatedAt: now };
}

/** Where a folder action puts cards: the folder, and the one left behind. */
export interface FolderTarget {
  folderId: string;
  fromFolderId?: string;
}

const folderIdsAfter = (
  current: readonly string[],
  action: FolderAction,
  folder: FolderTarget
): string[] => {
  if (action === "removeFromFolder") {
    return current.filter((id) => id !== folder.folderId);
  }
  let kept = [...current];
  if (action === "moveToFolder") {
    kept = folder.fromFolderId
      ? current.filter((id) => id !== folder.fromFolderId)
      : [];
  }
  return kept.includes(folder.folderId) ? kept : [...kept, folder.folderId];
};

/** The card as a bulk action will leave it. */
export function applyBulkActionToCard(
  card: ClientCard,
  action: BulkCardAction,
  tags: readonly string[] = [],
  now = Date.now(),
  folder?: FolderTarget
): ClientCard {
  if (
    action === "addToFolder" ||
    action === "removeFromFolder" ||
    action === "moveToFolder"
  ) {
    return folder
      ? cardWithFolderIds(
          card,
          folderIdsAfter(card.folderIds ?? [], action, folder),
          now
        )
      : card;
  }
  return bulkActionEdits(card, action, tags).reduce(
    (current, edit) => cardAfterFieldUpdate(current, edit, now) ?? current,
    card
  );
}

/**
 * Applies a card edit to every cached copy of the card. It only writes to
 * the local store, so it can be replayed.
 */
export function applyCardFieldUpdate(
  client: QueryClient,
  update: CardFieldUpdate,
  now = Date.now()
) {
  updateCardsInSearchQueries(
    client,
    new Set([update.cardId]),
    (card) => cardAfterFieldUpdate(card, update, now) ?? card
  );
}

/** A bulk action on many cards, as the selection bar sends it. */
export interface BulkUpdate {
  action: BulkCardAction;
  cardIds: string[];
  folderId?: string;
  fromFolderId?: string;
  tags?: string[];
}

export function applyBulkUpdate(
  client: QueryClient,
  { action, cardIds, folderId, fromFolderId, tags }: BulkUpdate,
  now = Date.now()
) {
  updateCardsInSearchQueries(client, new Set(cardIds), (card) =>
    applyBulkActionToCard(
      card,
      action,
      tags,
      now,
      folderId ? { folderId, fromFolderId } : undefined
    )
  );
}

const listsNewestFirst = (sort: LibraryQuery["sort"]) =>
  sort === undefined || sort === "newest";

export function addCardToSearchQueries(
  client: QueryClient,
  newCard: ClientCard
) {
  // The grid reads pages; a new card belongs on the first page of a list
  // ordered newest first, not inside a ranked search.
  for (const { query, data, queryKey } of searchesIn(client)) {
    const [first, ...rest] = data.pages;
    if (
      first &&
      listsNewestFirst(query.sort) &&
      !query.q?.trim() &&
      cardMatchesSearchQuery(newCard, query)
    ) {
      client.setQueryData<CardPages>(queryKey, {
        ...data,
        pages: [{ ...first, items: [newCard, ...first.items] }, ...rest],
      });
    }
  }
}

/** The link in content that is only a link, as a re-save would match it. */
const bareLinkKey = (content: string): string | undefined => {
  const { url, cleanedContent } = extractUrlFromContent(content);
  return url && cleanedContent === url ? (urlKey(url) ?? url) : undefined;
};

const linkKeyOf = (card: ClientCard) =>
  card.url ? (urlKey(card.url) ?? card.url) : undefined;

function findSavedLink(
  client: QueryClient,
  key: string
): ClientCard | undefined {
  const matches = (card: ClientCard) =>
    card.type === "link" && !card.isDeleted && linkKeyOf(card) === key;
  for (const { data } of searchesIn(client)) {
    for (const page of data.pages) {
      const found = page.items.find(matches);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

/** A note being saved, shown until the save's answer arrives. */
const placeholderNote = (
  id: string,
  content: string,
  now: number
): ClientCard => ({
  aiTags: [],
  appUrl: "",
  content,
  createdAt: now,
  id,
  isArchived: false,
  isDeleted: false,
  isFavorited: false,
  savedAt: now,
  tags: [],
  title: "",
  type: "text",
  updatedAt: now,
});

/**
 * Shows a note or link being saved from the composer. A bare link already in
 * a loaded list is saved again on the server, which moves it to the top, so
 * it moves up here too instead of a second tile appearing beside it; any
 * other capture gets a placeholder tile at the top. Both go once the save's
 * result arrives.
 */
export function addCaptureToSearchQueries(
  client: QueryClient,
  capture: { content: string; id: string; now: number }
) {
  const { content, id, now } = capture;
  const key = bareLinkKey(content);
  const saved = key ? findSavedLink(client, key) : undefined;
  if (!saved) {
    addCardToSearchQueries(client, placeholderNote(id, content, now));
    return;
  }
  updateCardInSearchQueries(client, saved.id, () => null);
  addCardToSearchQueries(client, {
    ...saved,
    savedAt: now,
    updatedAt: now,
    isArchived: false,
    archivedAt: null,
  });
}
