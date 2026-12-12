import type { V1Result } from "@teak/api/operations";
import { SEARCH_DEFAULT_CARD_LIMIT } from "@teak/shared";
import {
  type InfiniteData,
  type QueryKey,
  type SkipToken,
  skipToken,
} from "@/lib/appStore";
import {
  inputOf,
  PAGE_FRESH_MS,
  v1Pages,
  v1Query,
  v1QueryOrNull,
} from "../appQueries";
import type { ClientCard } from "../cardTypes";
import {
  type LibraryArgs,
  type LibraryQuery,
  libraryInput,
} from "../librarySearch";
import type { V1Refusal } from "../v1Errors";

/** How many cards a page of the library holds. */
export const LIBRARY_PAGE_SIZE = SEARCH_DEFAULT_CARD_LIMIT;

const selectHighlights = (answer: V1Result<"listHighlights">) => answer.items;

const notFound = ({ code }: V1Refusal) => code === "NOT_FOUND";

/** A card ID from a link or a stale list: one that names no card finds none. */
const noSuchCard = ({ code }: V1Refusal) =>
  code === "NOT_FOUND" || code === "INVALID_INPUT";

/** A new vault still being set up, or null once it's ready. */
const selectVaultSetup = ({ startedAt, status }: V1Result<"getVaultSetup">) =>
  status === "running" && startedAt !== null ? { startedAt } : null;

const selectCard = (card: V1Result<"getCard"> | null) =>
  card as ClientCard | null;

/** Every loaded page's cards in order, for a library read's `select`. */
export const libraryCards = (
  data: InfiniteData<V1Result<"listLibraryCards">, unknown>
): ClientCard[] => data.pages.flatMap((page) => page.items as ClientCard[]);

// The same page of the library: the same view and folder, whatever the
// search.
const samePage = (
  previous: Record<string, unknown> | undefined,
  next: Record<string, unknown> | undefined
): boolean => {
  const before = (previous?.query ?? {}) as LibraryQuery;
  const after = (next?.query ?? {}) as LibraryQuery;
  return (
    before.folder === after.folder &&
    before.folderQuery === after.folderQuery &&
    before.favorited === after.favorited &&
    before.trashed === after.trashed &&
    before.archived === after.archived
  );
};

/**
 * A library read's `placeholderData`: while a new search loads, the grid
 * keeps showing the last answer on the same page, narrowed by the search
 * box, instead of a skeleton. Another page starts empty.
 */
export const keepSamePage =
  (queryKey: QueryKey) =>
  <Data>(
    previous: Data | undefined,
    previousQuery: { queryKey: QueryKey } | undefined
  ): Data | undefined =>
    previousQuery &&
    samePage(inputOf(previousQuery.queryKey), inputOf(queryKey))
      ? previous
      : undefined;

const selectPinned = ({ items }: V1Result<"listCards">) =>
  items as ClientCard[];

const selectLinkTargets = ({ items }: V1Result<"listCardLinkTargets">) => items;

const selectTopSites = ({ items }: V1Result<"listTopSites">) => items;

const selectHidden = ({ hidden }: V1Result<"getHiddenCards">) => hidden;

/** One card by its ID, in Trash or not, or null for one that isn't there. */
const oneCard = (input: { id: string } | SkipToken) => ({
  ...v1QueryOrNull(
    "getCard",
    input === skipToken
      ? skipToken
      : {
          params: { cardId: input.id.trim() },
          query: { includeTrashed: true },
        },
    noSuchCard
  ),
  select: selectCard,
  staleTimeMs: 5000,
});

/** The view an empty screen asks about: a folder or a library view. */
export type HiddenCardsView =
  | { folderId: string }
  | { view: "all" | "favorites" | "archive" | "trash" };

/** Reads of cards, their links and their processing. */
export const cardQueries = {
  /** The library's grid and every card list, a page at a time. */
  search: (args: LibraryArgs | SkipToken, numItems = LIBRARY_PAGE_SIZE) => ({
    staleTimeMs: PAGE_FRESH_MS,
    ...v1Pages(
      "listLibraryCards",
      args === skipToken ? skipToken : libraryInput(args),
      numItems
    ),
  }),
  card: oneCard,
  /** A card a link names; the link may hold anything. */
  byUrlId: oneCard,
  backlinks: (input: { cardId: string } | SkipToken) =>
    v1Query(
      "listCardBacklinks",
      input === skipToken ? skipToken : { params: input }
    ),
  linkTargets: (input: { cardIds: string[] } | SkipToken) => ({
    ...v1Query(
      "listCardLinkTargets",
      input === skipToken ? skipToken : { query: { id: input.cardIds } }
    ),
    select: selectLinkTargets,
  }),
  /** The pinned cards in pin order, as the grid lists them. */
  pinned: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1Query(
      "listCards",
      input === skipToken
        ? skipToken
        : { query: { pinned: true, include: "content,metadata,processing" } }
    ),
    staleTimeMs: PAGE_FRESH_MS,
    select: selectPinned,
  }),
  topSites: (input: { limit: number } | SkipToken) => ({
    ...v1Query(
      "listTopSites",
      input === skipToken ? skipToken : { query: input }
    ),
    select: selectTopSites,
  }),
  similarAnchor: (input: { cardId: string } | SkipToken) =>
    v1Query(
      "getCardSimilarSummary",
      input === skipToken ? skipToken : { params: input }
    ),
  trashCount: (input: Record<string, never> | SkipToken = {}) =>
    v1Query("getTrashCount", input === skipToken ? skipToken : {}),
  /** Whether an empty view hides cards, such as hidden-tag ones. */
  viewHasHiddenCards: (input: HiddenCardsView | SkipToken) => ({
    ...v1Query(
      "getHiddenCards",
      input === skipToken
        ? skipToken
        : {
            query:
              "folderId" in input
                ? { folder: input.folderId }
                : { view: input.view },
          }
    ),
    select: selectHidden,
  }),
  /** A card's highlights; the cache holds the answer's `items`. */
  highlights: (input: { cardId: string } | SkipToken) => ({
    ...v1Query(
      "listHighlights",
      input === skipToken ? skipToken : { params: input }
    ),
    select: selectHighlights,
  }),
  /** Whether a link was found dead: the answer's `check`, or null. */
  linkCheck: (input: { cardId: string } | SkipToken) => ({
    ...v1Query(
      "getCardLinkCheck",
      input === skipToken ? skipToken : { params: input }
    ),
    select: (answer: V1Result<"getCardLinkCheck">) => answer.check,
  }),
  /** How a paste of many links is going, or null once it's gone. */
  linkPaste: (input: { pasteId: string } | SkipToken) =>
    v1QueryOrNull(
      "getLinkPaste",
      input === skipToken ? skipToken : { params: input },
      notFound
    ),
  /** A new vault's setup; the cache holds `GET /v1/vault-setup`'s answer. */
  vaultSetup: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1Query("getVaultSetup", input === skipToken ? skipToken : {}),
    select: selectVaultSetup,
  }),
};
