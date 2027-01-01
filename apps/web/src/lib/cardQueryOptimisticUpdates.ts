import { combineSearchQueries, filterLocalCards } from "@teak/shared";
import type { BulkCardAction } from "@teak/shared/cards/bulkCardActions";
import type { ColorHueBucket, VisualStyle } from "@teak/shared/constants";
import { isHiddenTagList, normalizeTagList } from "@teak/shared/cards/tags";
import type { TaskEdit } from "@teak/shared/text/taskLists";
import { extractUrlFromContent } from "@teak/shared/utils/linkDetection";
import { urlKey } from "@teak/shared/utils/urlKey";
import type { AppStore, InfiniteData } from "@/lib/appStore";
import type { PageParam, V1Page } from "./appQueries";
import { APP_QUERY_ROOT } from "./appQueryClient";
import { findTag, tagsWithAdded, tagsWithout } from "./cardTags";
import type { ClientCard } from "./cardTypes";
import type { LibraryQuery } from "./librarySearch";
import { loadedMarkdownTools } from "./markdownLater";
import { editPaletteColors } from "./paletteColors";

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
      textMatchedByServer: true,
      types: query.type,
    }).length === 1
  );
}

type CardPages = InfiniteData<V1Page<ClientCard>, PageParam>;

const SEARCH = [APP_QUERY_ROOT, "listLibraryCards"] as const;

const searchesIn = (client: AppStore) =>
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

export function cachedCard(
  client: AppStore,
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
  client: AppStore,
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
  client: AppStore,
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

function updateCardsInDetailQueries(
  client: AppStore,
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
  | "task"
  | "unarchive"
  | "undone"
  | "url";

type FolderAction = Extract<
  BulkCardAction,
  "addToFolder" | "removeFromFolder" | "moveToFolder"
>;

export interface CardFieldEdit {
  field: CardField;
  tagToRemove?: string;
  task?: TaskEdit;
  value?: boolean | string | string[] | null;
}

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

/** `card` with other words, and its tile's with them. */
const withContent = (card: ClientCard, content: string): ClientCard => {
  const { tileText: _old, ...rest } = card;
  const tools = loadedMarkdownTools();
  return {
    ...rest,
    content,
    // Until the tools are here, the tile works it out as it draws.
    ...(tools && {
      tileText: tools.cardTileText({ content, type: card.type }),
    }),
  };
};

export function cardAfterFieldUpdate(
  card: ClientCard,
  { field, value, tagToRemove, task }: CardFieldEdit,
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
    case "task": {
      const tools = loadedMarkdownTools();
      const content =
        task && tools && card.content && tools.withTask(card.content, task);
      if (!content) {
        return null;
      }
      return { ...withContent(card, content), updatedAt: now };
    }
    case "tags": {
      const tags = Array.isArray(value)
        ? normalizeTagList(value, card.tags)
        : [];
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
      if (field === "content" && typeof value === "string" && value.trim()) {
        return { ...withContent(card, value.trim()), updatedAt: now };
      }
      return {
        ...card,
        [field]: typeof value === "string" ? value.trim() || null : value,
        ...(field === "metadataTitle" ? { metadataTitleEdited: true } : {}),
        updatedAt: now,
      };
  }
}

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

export function applyBulkActionToCard(
  card: ClientCard,
  action: BulkCardAction,
  tags: readonly string[] | undefined,
  now: number,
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

export function applyCardFieldUpdate(
  client: AppStore,
  update: CardFieldUpdate,
  now = client.now()
) {
  updateCardsInSearchQueries(
    client,
    new Set([update.cardId]),
    (card) => cardAfterFieldUpdate(card, update, now) ?? card
  );
}

export interface BulkUpdate {
  action: BulkCardAction;
  cardIds: string[];
  folderId?: string;
  fromFolderId?: string;
  tags?: string[];
}

export function applyBulkUpdate(
  client: AppStore,
  { action, cardIds, folderId, fromFolderId, tags }: BulkUpdate,
  now = client.now()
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

export const listsNewestFirst = (sort: LibraryQuery["sort"]) =>
  sort === undefined || sort === "newest";

export function addCardToSearchQueries(client: AppStore, newCard: ClientCard) {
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

const savedTime = (card: ClientCard) => card.savedAt ?? card.createdAt;

/**
 * Puts a card back where the newest-first lists show it, such as an unpinned
 * one. A list that isn't loaded that far shows it once it is.
 */
export function placeCardInSearchQueries(client: AppStore, card: ClientCard) {
  for (const { query, data, queryKey } of searchesIn(client)) {
    if (
      !listsNewestFirst(query.sort) ||
      query.q?.trim() ||
      query.folderQuery !== undefined ||
      !cardMatchesSearchQuery(card, query) ||
      data.pages.some(({ items }) => items.some(({ id }) => id === card.id))
    ) {
      continue;
    }
    const goesBefore = ({ items }: V1Page<ClientCard>) =>
      items.findIndex((other) => savedTime(other) < savedTime(card));
    const found = data.pages.findIndex((page) => goesBefore(page) >= 0);
    const last = data.pages.length - 1;
    const at = found < 0 && !data.pages[last]?.pageInfo.hasMore ? last : found;
    const page = data.pages[at];
    if (!page) {
      continue;
    }
    const index = found < 0 ? page.items.length : goesBefore(page);
    client.setQueryData<CardPages>(queryKey, {
      ...data,
      pages: data.pages.with(at, {
        ...page,
        items: page.items.toSpliced(index, 0, card),
      }),
    });
  }
}

const bareLinkKey = (content: string): string | undefined => {
  const { url, cleanedContent } = extractUrlFromContent(content);
  return url && cleanedContent === url ? (urlKey(url) ?? url) : undefined;
};

const linkKeyOf = (card: ClientCard) =>
  card.url ? (urlKey(card.url) ?? card.url) : undefined;

function findSavedLink(client: AppStore, key: string): ClientCard | undefined {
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

/** Shows a note being saved; answers its placeholder, if it has its own. */
export function addCaptureToSearchQueries(
  client: AppStore,
  capture: { content: string; id: string; now: number }
): ClientCard | undefined {
  const { content, id, now } = capture;
  const key = bareLinkKey(content);
  const saved = key ? findSavedLink(client, key) : undefined;
  if (!saved) {
    const placeholder = placeholderNote(id, content, now);
    addCardToSearchQueries(client, placeholder);
    return placeholder;
  }
  updateCardInSearchQueries(client, saved.id, () => null);
  addCardToSearchQueries(client, {
    ...saved,
    savedAt: now,
    updatedAt: now,
    isArchived: false,
    archivedAt: null,
  });
  return undefined;
}
