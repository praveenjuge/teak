import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { combineSearchQueries, filterLocalCards } from "@teak/shared";
import type { FunctionArgs } from "@teak/shared/appApi";
import { api } from "@teak/shared/appApi";
import type { BulkCardAction } from "@teak/shared/bulkCardActions";
import type { Doc, Id } from "@teak/shared/model";
import { isHiddenTagList, normalizeTagList } from "@teak/shared/tags";
import { extractUrlFromContent } from "@teak/shared/utils/linkDetection";
import { urlKey } from "@teak/shared/utils/urlKey";
import type { Page, PageParam } from "./appQueries";
import { APP_QUERY_ROOT } from "./appQueryClient";
import { findTag, tagsWithAdded, tagsWithout } from "./cardTags";
import { editPaletteColors } from "./paletteColors";

type SearchCardsPaginatedArgs = FunctionArgs<
  typeof api.cards.searchCardsPaginated
>;
type SearchFilterArgs = Omit<SearchCardsPaginatedArgs, "paginationOpts">;

export function cardMatchesSearchQuery(
  card: Doc<"cards">,
  args: SearchFilterArgs
): boolean {
  if (args.excludePinned && card.pinPosition !== undefined) {
    return false;
  }
  const isSmartFolder = args.folderQuery !== undefined;
  if (
    args.folderId &&
    !isSmartFolder &&
    !(card.folderIds ?? []).includes(args.folderId)
  ) {
    return false;
  }
  const searchTerms = isSmartFolder
    ? combineSearchQueries(args.folderQuery ?? "", args.searchQuery ?? "")
    : args.searchQuery;
  if (searchTerms === null) {
    return false;
  }
  return (
    filterLocalCards([card], {
      createdAtRange: args.createdAtRange,
      favoritesOnly: args.favoritesOnly,
      hexFilters: args.hexFilters,
      hueFilters: args.hueFilters,
      searchTerms,
      showArchivedOnly: args.showArchivedOnly,
      showTrashOnly: args.showTrashOnly,
      styleFilters: args.styleFilters,
      tag: args.tag,
      // Every card here came back from the server for these args, so a match
      // on text the client lacks (a PDF's text, a meaning match) still holds.
      textMatchedByServer: true,
      types: args.types,
    }).length === 1
  );
}

type CardPages = InfiniteData<Page<Doc<"cards">>, PageParam>;

const SEARCH = [APP_QUERY_ROOT, api.cards.searchCardsPaginated] as const;

/** Each cached card search with the filters it was read with. */
const searchesIn = (client: QueryClient) =>
  client
    .getQueriesData<CardPages>({ queryKey: SEARCH })
    .flatMap(([queryKey, data]) =>
      Array.isArray(data?.pages)
        ? [
            {
              args: queryKey[2] as SearchFilterArgs,
              data: data as CardPages,
              queryKey,
            },
          ]
        : []
    );

export function updateCardInSearchQueries(
  client: QueryClient,
  cardId: Id<"cards">,
  updater: (card: Doc<"cards">) => Doc<"cards"> | null
) {
  let updatedCard: Doc<"cards"> | null | undefined;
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
  updater: (card: Doc<"cards">) => Doc<"cards"> | null
) {
  const updateCards = (
    cards: Doc<"cards">[],
    args: SearchFilterArgs
  ): Doc<"cards">[] =>
    cards
      .map((card) => (cardIds.has(card._id) ? updater(card) : card))
      .filter((card): card is Doc<"cards"> => card !== null)
      .filter((card) => cardMatchesSearchQuery(card, args));

  // Only the paginated search is ever kept on screen; WebMCP's one-shot
  // `searchCards` reads have no cache here to patch.
  for (const { args, data, queryKey } of searchesIn(client)) {
    client.setQueryData<CardPages>(queryKey, {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        page: updateCards(page.page, args),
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
  updater: (card: Doc<"cards">) => Doc<"cards"> | null
) {
  for (const name of [api.cards.getCardByUrlId, api.cards.getCard]) {
    for (const [queryKey, value] of client.getQueriesData<Doc<"cards">>({
      queryKey: [APP_QUERY_ROOT, name],
    })) {
      if (!(value && cardIds.has(value._id))) {
        continue;
      }
      const nextCard = updater(value);
      if (nextCard) {
        client.setQueryData(queryKey, { ...value, ...nextCard });
      }
    }
  }
}

type UpdateCardFieldArgs = FunctionArgs<typeof api.cards.updateCardField>;
type BulkUpdateCardsArgs = FunctionArgs<typeof api.cards.bulkUpdateCards>;
export type CardField = UpdateCardFieldArgs["field"];

type FolderAction = Extract<
  BulkCardAction,
  "addToFolder" | "removeFromFolder" | "moveToFolder"
>;

/** One `updateCardField` edit, as a bulk action makes it on the server. */
export interface CardFieldEdit {
  field: CardField;
  tagToRemove?: string;
  value?: UpdateCardFieldArgs["value"];
}

const TEXT_FIELDS = new Set<CardField>([
  "aiSummary",
  "content",
  "metadataTitle",
  "notes",
  "url",
]);

/**
 * The card as `updateCardField` will leave it, or `null` for a field the
 * client leaves to the server. A change the server skips (deleting a card
 * already in Trash) keeps the card as it is.
 */
export function cardAfterFieldUpdate(
  card: Doc<"cards">,
  { field, value, tagToRemove }: CardFieldEdit,
  now: number
): Doc<"cards"> | null {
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
        : {
            ...card,
            isDeleted: true,
            deletedAt: now,
            pinPosition: undefined,
            updatedAt: now,
          };
    case "restore":
      return card.isDeleted
        ? {
            ...card,
            isDeleted: undefined,
            deletedAt: undefined,
            updatedAt: now,
          }
        : card;
    case "archive":
      return card.isArchived
        ? card
        : {
            ...card,
            isArchived: true,
            archivedAt: now,
            pinPosition: undefined,
            updatedAt: now,
          };
    case "unarchive":
      return card.isArchived
        ? {
            ...card,
            isArchived: undefined,
            archivedAt: undefined,
            updatedAt: now,
          }
        : card;
    case "done":
    case "undone":
      return card.type === "link"
        ? {
            ...card,
            completedAt:
              field === "done" ? (card.completedAt ?? now) : undefined,
            updatedAt: now,
          }
        : card;
    case "tags": {
      const normalized = Array.isArray(value)
        ? normalizeTagList(value as string[])
        : [];
      const tags = normalized.length > 0 ? normalized : undefined;
      return {
        ...card,
        tags,
        isHidden: isHiddenTagList(tags) ? true : undefined,
        updatedAt: now,
      };
    }
    case "removeAiTag": {
      if (!tagToRemove) {
        return null;
      }
      const aiTags = card.aiTags?.filter((tag) => tag !== tagToRemove);
      return {
        ...card,
        aiTags: aiTags && aiTags.length > 0 ? aiTags : undefined,
        updatedAt: now,
      };
    }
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
        [field]: typeof value === "string" ? value.trim() || undefined : value,
        ...(field === "metadataTitle" ? { metadataTitleEdited: true } : {}),
        updatedAt: now,
      };
  }
}

/**
 * The edits `bulkUpdateCards` makes to one card, as the server's
 * `applyCardAction` makes them, for any action but a folder one.
 */
export function bulkActionEdits(
  card: Doc<"cards">,
  action: Exclude<BulkCardAction, FolderAction>,
  tags: readonly string[] = []
): CardFieldEdit[] {
  switch (action) {
    case "favorite":
    case "unfavorite": {
      const isFavorited = action === "favorite";
      return Boolean(card.isFavorited) === isFavorited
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
      return next.length === (card.tags ?? []).length
        ? []
        : [{ field: "tags", value: next }];
    }
    case "removeTags": {
      const kept = tagsWithout(card.tags, tags);
      const edits: CardFieldEdit[] =
        kept.length === (card.tags ?? []).length
          ? []
          : [{ field: "tags", value: kept }];
      for (const aiTag of card.aiTags ?? []) {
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
  card: Doc<"cards">,
  folderIds: readonly string[],
  now: number
): Doc<"cards"> {
  const current = (card.folderIds ?? []) as string[];
  if (
    folderIds.length === current.length &&
    folderIds.every((id, index) => id === current[index])
  ) {
    return card;
  }
  return {
    ...card,
    folderIds: (folderIds.length > 0
      ? [...folderIds]
      : undefined) as Doc<"cards">["folderIds"],
    updatedAt: now,
  };
}

const folderIdsAfter = (
  current: readonly string[],
  action: FolderAction,
  folder: { folderId: string; fromFolderId?: string }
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

/** The card as `bulkUpdateCards` will leave it. */
export function applyBulkActionToCard(
  card: Doc<"cards">,
  action: BulkCardAction,
  tags: readonly string[] = [],
  now = Date.now(),
  folder?: { folderId: string; fromFolderId?: string }
): Doc<"cards"> {
  if (
    action === "addToFolder" ||
    action === "removeFromFolder" ||
    action === "moveToFolder"
  ) {
    return folder
      ? cardWithFolderIds(
          card,
          folderIdsAfter((card.folderIds ?? []) as string[], action, folder),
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
 * Applies an `updateCardField` edit to every cached copy of the card. It only
 * writes to the local store, so it can be replayed.
 */
export function applyCardFieldUpdate(
  client: QueryClient,
  args: UpdateCardFieldArgs,
  now = Date.now()
) {
  updateCardsInSearchQueries(
    client,
    new Set([args.cardId]),
    (card) => cardAfterFieldUpdate(card, args, now) ?? card
  );
}

export function applyBulkUpdate(
  client: QueryClient,
  { action, cardIds, folderId, fromFolderId, tags }: BulkUpdateCardsArgs,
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

const listsNewestFirst = (sort: SearchFilterArgs["sort"]) =>
  sort === undefined || sort === "newest";

export function addCardToSearchQueries(
  client: QueryClient,
  newCard: Doc<"cards">
) {
  // The grid reads pages; a new card belongs on the first page of a list
  // ordered newest first, not inside a ranked search.
  for (const { args, data, queryKey } of searchesIn(client)) {
    const [first, ...rest] = data.pages;
    if (
      first &&
      listsNewestFirst(args.sort) &&
      !args.searchQuery?.trim() &&
      cardMatchesSearchQuery(newCard, args)
    ) {
      client.setQueryData<CardPages>(queryKey, {
        ...data,
        pages: [{ ...first, page: [newCard, ...first.page] }, ...rest],
      });
    }
  }
}

/** The link in content that is only a link, as a re-save would match it. */
const bareLinkKey = (content: string): string | undefined => {
  const { url, cleanedContent } = extractUrlFromContent(content);
  return url && cleanedContent === url ? (urlKey(url) ?? url) : undefined;
};

const linkKeyOf = (card: Doc<"cards">) =>
  card.urlKey ?? (card.url ? (urlKey(card.url) ?? card.url) : undefined);

function findSavedLink(
  client: QueryClient,
  key: string
): Doc<"cards"> | undefined {
  const matches = (card: Doc<"cards">) =>
    card.type === "link" && !card.isDeleted && linkKeyOf(card) === key;
  for (const { data } of searchesIn(client)) {
    for (const page of data.pages) {
      const found = page.page.find(matches);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

/**
 * Shows a note or link being saved from the composer. A bare link already in
 * a loaded list is saved again on the server, which moves it to the top, so
 * it moves up here too instead of a second tile appearing beside it; any
 * other capture gets a placeholder tile at the top. Both go once the save's
 * result arrives.
 */
export function addCaptureToSearchQueries(
  client: QueryClient,
  capture: { content: string; id: Id<"cards">; now: number }
) {
  const { content, id, now } = capture;
  const key = bareLinkKey(content);
  const saved = key ? findSavedLink(client, key) : undefined;
  if (!saved) {
    addCardToSearchQueries(client, {
      _id: id,
      _creationTime: now,
      userId: "",
      content,
      type: "text",
      createdAt: now,
      savedAt: now,
      updatedAt: now,
    });
    return;
  }
  updateCardInSearchQueries(client, saved._id, () => null);
  addCardToSearchQueries(client, {
    ...saved,
    savedAt: now,
    updatedAt: now,
    isArchived: undefined,
    archivedAt: undefined,
  });
}
