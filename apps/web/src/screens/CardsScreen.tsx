import type { Id } from "@teak/api/appApi/model";
import { useTranslations } from "@teak/i18n/react";
import { parseSearchQuery } from "@teak/shared";
import { captureEvent } from "@teak/shared/analytics";
import { Effect } from "effect";
import type { ReactNode } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { PageHeader, PageTitle } from "@/components/app-shell/PageHeader";
import type { CardWithUrls } from "@/components/cards";
import { VaultSetupState } from "@/components/feedback/VaultSetupState";
import { AddCardForm } from "@/components/forms";
import { AddCardButton } from "@/components/forms/AddCardActions";
import { useSaveSearchAsNote } from "@/components/forms/useSaveNote";
import { MasonryGrid, type MasonryGridHandle } from "@/components/grids";
import { CardsSearchHeader } from "@/components/search";
import { SearchResultsSummary } from "@/components/search/SearchResultsSummary";
import { toast } from "@/components/ui/toast";
import { useCardModalFilterActions } from "@/hooks/useCardModalFilterActions";
import {
  type SearchUrlUpdate,
  type SearchUrlWriteOptions,
  useCardsSearchController,
} from "@/hooks/useCardsSearchController";
import { useVaultSetup } from "@/hooks/useVaultSetup";
import { skipToken, useInfiniteQuery, useQuery } from "@/lib/appStore";
import type { ClientCard } from "@/lib/cardTypes";
import { clipFolderName } from "@/lib/clipFolderName";
import { cardQueries, keepSamePage, libraryCards } from "@/lib/queries/cards";
import { folderQueries } from "@/lib/queries/folders";
import { fire, useScoped, whenIdle } from "@/lib/scoped";
import {
  LazyConnectedCardModal as ConnectedCardModal,
  preloadCardModal,
} from "../components/card-modal/LazyCardModal";
import { EmptyTrashButton } from "../components/cards/EmptyTrashButton";
import { TrashRetentionNote } from "../components/cards/TrashRetentionNote";
import type { CardOpenOrigin } from "../components/cards/types";
import { FolderPageTitle } from "../components/folders/FolderPageTitle";
import { SmartFolderQuery } from "../components/folders/SmartFolderQuery";
import {
  FolderNameDialog,
  preloadLibraryDialogs,
  TagManagementModal,
} from "../components/lazyDialogs";
import { PinnedStrip } from "../components/pinned";
import { ConnectedRevisitDeck } from "../components/revisit/ConnectedRevisitDeck";
import { focusRevisitDeck } from "../components/revisit/RevisitDeck";
import { type GridCardAction, useCardActions } from "../hooks/useCardActions";
import type { CloseCardOptions } from "../hooks/useCardQueryParamState";
import { useCardStepping } from "../hooks/useCardStepping";
import { useCardTagEditor } from "../hooks/useCardTagEditor";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { useFolders } from "../hooks/useFolders";
import { useLoadUntilMatches } from "../hooks/useLoadUntilMatches";
import { useNoResultsHelp } from "../hooks/useNoResultsHelp";
import { usePinnedStrip } from "../hooks/usePinnedCards";
import { useRelevanceRanking } from "../hooks/useRelevanceRanking";
import { useRevisitMode } from "../hooks/useRevisitMode";
import { useSearchAnalytics } from "../hooks/useSearchAnalytics";
import { useSearchResults } from "../hooks/useSearchResults";
import { useSemanticSearch } from "../hooks/useSemanticSearch";
import { useStableHandlers } from "../hooks/useStableHandlers";
import { useViewHasHiddenCards } from "../hooks/useViewHasHiddenCards";
import type { CardView } from "../lib/cardActions";
import {
  buildSmartFolderQuery,
  type FolderSummary,
  manualFolders,
} from "../lib/folders";
import {
  type LibraryView,
  libraryViewLabel,
  libraryViewSearchPlaceholder,
} from "../lib/libraryViews";
import { gridCardsQueryArgs } from "../lib/pinnedCards";
import type { SearchUrlState } from "../lib/searchUrlState";
import { CardsEmptyState } from "./CardsEmptyState";

// One empty list, so a screen that syncs state when its cards change doesn't
// loop while they load.
const NO_CARDS: ClientCard[] = [];

interface CardsScreenProps {
  addToFolderId?: string;
  folderId?: string;
  headerLeading?: ReactNode;
  onAddCardsToFolder: (folderId: string) => void;
  onAddToFolderDone: (folderId: string, added: boolean) => void;
  onCloseCard: (options?: CloseCardOptions) => void;
  onNavigateView: (view: LibraryView) => void;
  onOpenCard: (cardId: string) => void;
  onOpenFolder: (folderId: string) => void;
  /** Runs this page's search in the whole library instead. */
  onSearchEverything: () => void;
  /** Writes a change to the URL's search. */
  onSearchUrlStateChange: (
    update: SearchUrlUpdate,
    options?: SearchUrlWriteOptions
  ) => void;
  onSwitchCard: (cardId: string) => void;
  queryRetryKey?: string;
  /** The URL's search now, ahead of `searchUrlState` during a write. */
  readSearchUrlState: () => SearchUrlState;
  searchUrlState: SearchUrlState;
  selectedCardId: string | null;
  view?: LibraryView;
}

export function CardsScreen({
  addToFolderId,
  folderId,
  onAddCardsToFolder,
  onAddToFolderDone,
  selectedCardId,
  onOpenCard,
  onCloseCard,
  onOpenFolder,
  queryRetryKey,
  headerLeading,
  onNavigateView,
  view,
  searchUrlState,
  onSearchEverything,
  onSearchUrlStateChange,
  onSwitchCard,
  readSearchUrlState,
}: CardsScreenProps) {
  const t = useTranslations("screens.cards");
  const tv = useTranslations("lib.libraryViews");
  const [tagManagementCardId, setTagManagementCardId] = useState<string | null>(
    null
  );
  const gridRef = useRef<MasonryGridHandle | null>(null);
  const returnFocusToGrid = useCallback(
    (cardId: string) => gridRef.current?.returnFocusTo(cardId) ?? false,
    []
  );
  const folder: FolderSummary | null | undefined = useQuery(
    folderQueries.folder(folderId ? { folderId } : skipToken)
  ).data;
  const addToFolder: FolderSummary | null | undefined = useQuery(
    folderQueries.folder(
      addToFolderId ? { folderId: addToFolderId } : skipToken
    )
  ).data;
  const isFolderView = Boolean(folderId);
  const isSmartFolder = folder?.kind === "smart";
  const gridAddToFolder = useMemo(
    () =>
      addToFolder ? { id: addToFolder.id, name: addToFolder.name } : undefined,
    [addToFolder]
  );
  const gridFolder = useMemo(
    () =>
      folder && !isSmartFolder
        ? { id: folder.id, name: folder.name }
        : undefined,
    [folder, isSmartFolder]
  );
  const vaultSetup = useVaultSetup();
  const searchController = useCardsSearchController({
    folderId: folder?.id as Id<"folders"> | undefined,
    folderQuery: isSmartFolder ? (folder?.query ?? "") : undefined,
    onNavigateView,
    onUrlStateChange: onSearchUrlStateChange,
    readUrlState: readSearchUrlState,
    urlState: searchUrlState,
    view,
  });
  const { showSearch } = searchController;

  const queryArgs = searchController.queryArgs;
  const pinned = usePinnedStrip({ addToFolderId, folderId, queryArgs, view });
  const relevance = useRelevanceRanking({
    ...queryArgs,
    enabled: !(isFolderView && !folder),
  });
  const libraryRead = cardQueries.search(
    (isFolderView && !folder) || relevance.holding
      ? skipToken
      : {
          ...gridCardsQueryArgs(queryArgs, pinned.shown),
          ...(relevance.useRelevanceScores ? { useRelevanceScores: true } : {}),
          ...(queryRetryKey ? { retryKey: queryRetryKey } : {}),
        }
  );
  const {
    data: cards = NO_CARDS,
    fetchNextPage,
    hasNextPage: cardsHaveMore,
    isFetchingNextPage: cardsLoadingMore,
    isPlaceholderData,
    status: cardsStatus,
  } = useInfiniteQuery({
    ...libraryRead,
    select: libraryCards,
    placeholderData: keepSamePage(libraryRead.queryKey),
  });
  // The last search's cards stand in while this one loads, so they say
  // nothing about this search's answer: an empty one isn't "Nothing found".
  const cardsPending = cardsStatus === "pending" || isPlaceholderData;
  const cardsLoaded = cardsStatus === "success" && !isPlaceholderData;
  const semanticSearch = useSemanticSearch({
    ...queryArgs,
    enabled: !(isFolderView && !folder),
  });
  const similarity = useMemo(
    () => parseSearchQuery(queryArgs.searchQuery ?? "").similarity ?? null,
    [queryArgs.searchQuery]
  );
  const anchorCardId =
    similarity?.kind === "like" ? similarity.cardId : undefined;
  const listsTodo = useMemo(
    () =>
      parseSearchQuery(queryArgs.searchQuery ?? "").todo ||
      (isSmartFolder && parseSearchQuery(folder?.query ?? "").todo),
    [queryArgs.searchQuery, isSmartFolder, folder?.query]
  );
  const similarAnchor = useQuery(
    cardQueries.similarAnchor(
      anchorCardId ? { cardId: anchorCardId } : skipToken
    )
  ).data;
  let similarAnchorTitle: string | undefined;
  if (anchorCardId) {
    similarAnchorTitle =
      similarAnchor?.status === "unavailable"
        ? "unavailable card"
        : (similarAnchor?.title ?? "…");
  }

  const {
    addFilter,
    addQualifier,
    clearAllFilters,
    filterTags,
    hasNoFilters,
    hasNoSearchFilters,
    hexFilters,
    hueFilters,
    resetKey,
    searchBarProps,
    searchTerms,
    showArchivedOnly,
    showTrashOnly,
    styleFilters,
    tagFilter,
    timeFilter,
  } = searchController;
  const {
    displayCards,
    exactCount,
    relatedCount,
    setShowRelated,
    showRelated,
  } = useSearchResults(searchController, cards, { isPlaceholderData });
  const viewHasHiddenCards = useViewHasHiddenCards({
    asks:
      displayCards.length === 0 &&
      hasNoSearchFilters &&
      !cardsPending &&
      !(isFolderView && (folder === undefined || isSmartFolder)),
    folderId: folder?.id as Id<"folders"> | undefined,
    view: (view ?? "all") === "all" && showArchivedOnly ? "archive" : view,
  });
  const hiddenCardsHint = viewHasHiddenCards ? (
    <p className="text-muted-foreground text-xs">{t("hiddenCardsHint")}</p>
  ) : null;
  const showVaultSetup =
    vaultSetup === "settingUp" &&
    hasNoFilters &&
    !isFolderView &&
    (!view || view === "all");

  const [folderDialog, setFolderDialog] = useState<
    | { mode: "save"; query: string }
    | { focusQuery: boolean; mode: "edit" }
    | null
  >(null);
  const saveableQuery = useMemo(
    () =>
      buildSmartFolderQuery({
        folder,
        tag: tagFilter,
        terms: searchTerms,
        types: filterTags,
        view,
      }),
    [filterTags, folder, searchTerms, tagFilter, view]
  );
  const hasUnsavableFilters =
    styleFilters.length > 0 ||
    hueFilters.length > 0 ||
    hexFilters.length > 0 ||
    Boolean(timeFilter);
  const allFolders = useFolders();
  const folderNames = useMemo(
    () =>
      allFolders === undefined
        ? undefined
        : new Set(
            manualFolders(allFolders).map((item) => item.name.toLowerCase())
          ),
    [allFolders]
  );
  const editSmartFolder = useCallback(
    () => setFolderDialog({ mode: "edit", focusQuery: true }),
    []
  );
  const editFolder = useCallback(
    () => setFolderDialog({ mode: "edit", focusQuery: false }),
    []
  );

  const { isSeekingFirstMatch, requestMore: requestMoreCards } =
    useLoadUntilMatches({
      // What's shown, not what loaded: a page whose cards are all hidden
      // (related cards with "Hide related", or a smart folder's filter) must
      // still load the next one.
      count: displayCards.length,
      fetchNextPage,
      hasNextPage: cardsHaveMore,
      isFetchingNextPage: cardsLoadingMore,
    });

  useSearchAnalytics({
    active: searchController.hasActiveSearch,
    cardsPending,
    queryArgs,
    resultCount: cards.length,
    seekingFirstMatch: isSeekingFirstMatch,
    semanticPending: semanticSearch.isPending,
  });

  const hasCards = displayCards.length > 0;
  useScoped(
    () =>
      hasCards
        ? whenIdle(
            Effect.all(
              [
                Effect.tryPromise(() => preloadCardModal()),
                Effect.tryPromise(() => preloadLibraryDialogs()),
              ],
              { concurrency: "unbounded", mode: "result" }
            )
          )
        : Effect.void,
    [hasCards]
  );

  const selectedCard = useMemo(
    () =>
      displayCards.find((card: ClientCard) => card.id === selectedCardId) ??
      null,
    [displayCards, selectedCardId]
  );

  const stepping = useCardStepping({
    cards: displayCards,
    onSwitchCard,
    pinnedCards: pinned.strip.cards,
    selectedCardId,
  });

  const actions = useCardActions();
  const revisit = useRevisitMode({
    archiveOrTrash: showArchivedOnly || showTrashOnly,
    cardOpen: selectedCardId !== null,
    empty: displayCards.length === 0 && !cardsPending,
    librarySort: searchController.librarySort,
    reshuffle: searchController.reshuffle,
    runBulkAction: actions.runBulk,
    setSort: searchController.setSort,
  });

  // Adding or removing a tag can take the card out of this list (a hidden
  // tag, a tag filter); read it by id so the dialog never edits a stale list.
  const liveTagManagementCard: ClientCard | null | undefined = useQuery(
    cardQueries.card(
      tagManagementCardId ? { id: tagManagementCardId as string } : skipToken
    )
  ).data;
  const tagManagementCard = useMemo(
    () =>
      (liveTagManagementCard?.id === tagManagementCardId
        ? liveTagManagementCard
        : null) ??
      displayCards.find(
        (card: ClientCard) => card.id === tagManagementCardId
      ) ??
      null,
    [displayCards, liveTagManagementCard, tagManagementCardId]
  );

  const tagEditor = useCardTagEditor(tagManagementCard);

  // Where the card opened from, so the dialog grows out of it. Only a click
  // on a card has one; a card opened any other way grows from the middle.
  const [openOrigin, setOpenOrigin] = useState<{
    cardId: string;
    origin: CardOpenOrigin;
  } | null>(null);
  const handleCardClick = useCallback(
    (card: CardWithUrls, origin?: CardOpenOrigin) => {
      setOpenOrigin(origin ? { cardId: card.id, origin } : null);
      onOpenCard(card.id);
    },
    [onOpenCard]
  );

  // These close the card and change the search, so they replace the card's
  // URL: going Back would land after the search's own URL write.
  const closeCardForSearch = useCallback(
    () => onCloseCard({ replace: true }),
    [onCloseCard]
  );
  const { handleCardTypeClick, handleTagClick } = useCardModalFilterActions({
    addFilter,
    addQualifier,
    onCloseModal: closeCardForSearch,
  });

  const handleMoreLikeThis = useCallback(
    (cardId: string) => {
      onCloseCard({ replace: true });
      showSearch({ q: `like:${cardId}`, tag: "", types: [] });
      captureEvent("similar_search_opened", { source: "panel" });
    },
    [onCloseCard, showSearch]
  );

  const handleInvalidSelectedCard = useCallback(() => {
    onCloseCard();
    toast.error(t("cardNotFound"));
  }, [onCloseCard, t]);

  const composerHandlers = useStableHandlers({ onOpenCard });
  const gridHandlers = useStableHandlers({
    onAddToFolderDone: (added: boolean) => {
      if (addToFolder) {
        onAddToFolderDone(addToFolder.id, added);
      }
    },
    onBulkAction: actions.runBulk,
    onCardAction: (
      action: GridCardAction,
      card: ClientCard,
      source: "grid" | "shortcut"
    ) => {
      if (action === "addTags") {
        setTagManagementCardId(card.id);
      } else {
        fire(actions.run(action, card, source));
      }
    },
    onCardClick: handleCardClick,
    onDeleteForever: actions.deleteForever,
    onLoadMore: requestMoreCards,
  });

  const addCardForm = useMemo(
    () => <AddCardForm onOpenCard={composerHandlers.onOpenCard} />,
    [composerHandlers]
  );

  // The routes name each view's tab; a folder's tab takes the folder's name
  // once it loads, which the route can't know.
  let folderTabTitle: string | undefined;
  if (isFolderView) {
    folderTabTitle =
      folder === null
        ? t("folderNotFound")
        : (folder?.name ?? t("folderTitle"));
  }
  useDocumentTitle(folderTabTitle);

  const allFolderNames = useMemo(
    () => allFolders?.map((item) => item.name),
    [allFolders]
  );
  const noResultsHelp = useNoResultsHelp({
    controller: searchController,
    folderNames: allFolderNames,
    foundNothing:
      displayCards.length === 0 &&
      !hasNoSearchFilters &&
      cardsLoaded &&
      !cardsHaveMore &&
      !searchController.isSearchPending &&
      !semanticSearch.isPending,
  });
  // Words a search found nothing for can become a note, which the same
  // search then finds. Only where a new note shows: not Trash, Archive,
  // Favorites or a folder.
  const searchNote = useSaveSearchAsNote({
    noteText:
      showTrashOnly || showArchivedOnly || view === "favorites" || isFolderView
        ? null
        : noResultsHelp.noteText,
    onOpenCard: composerHandlers.onOpenCard,
  });

  let title: ReactNode = (
    <PageTitle>{libraryViewLabel(view ?? "all", tv)}</PageTitle>
  );
  if (isFolderView) {
    title = (
      <FolderPageTitle
        folder={folder}
        onEditFolder={editFolder}
        onEditSearch={editSmartFolder}
      />
    );
  }
  let searchPlaceholder = libraryViewSearchPlaceholder(view ?? "all", tv);
  if (folder) {
    searchPlaceholder = t("searchFolder", {
      folder: clipFolderName(folder.name),
    });
  } else if (isFolderView) {
    searchPlaceholder = t("searchThisFolder");
  }

  const folderMissing = isFolderView && folder === null;
  let gridView: CardView = "library";
  if (showTrashOnly) {
    gridView = "trash";
  } else if (showArchivedOnly) {
    gridView = "archive";
  }
  const isTrashView = view === "trash" && !isFolderView;
  const showsResultCount =
    !showVaultSetup &&
    (isSmartFolder || !hasNoSearchFilters) &&
    (displayCards.length > 0 || relatedCount > 0) &&
    !cardsPending;

  const content = (
    <>
      {folderMissing ? (
        // Nothing to search or arrange in a folder that isn't there.
        <PageHeader leading={headerLeading} title={title} />
      ) : (
        <CardsSearchHeader
          {...searchBarProps}
          HeaderActions={isTrashView ? <EmptyTrashButton /> : <AddCardButton />}
          leading={headerLeading}
          lockedChips={
            folder && isSmartFolder ? (
              <SmartFolderQuery
                className="max-w-[45%] shrink-0"
                folderNames={folderNames}
                inline
                query={folder.query ?? ""}
              />
            ) : undefined
          }
          onSaveSearch={
            saveableQuery === null
              ? undefined
              : () => setFolderDialog({ mode: "save", query: saveableQuery })
          }
          onSortChange={revisit.onSortChange}
          placeholder={searchPlaceholder}
          revisit={revisit.offer}
          similarAnchorTitle={similarAnchorTitle}
          title={title}
        />
      )}

      {folder && isSmartFolder ? (
        // Phones hide the search box behind its button, and the folder's
        // search with it; show the search the folder runs below the header.
        <SmartFolderQuery
          className="mb-3 sm:hidden"
          folderNames={folderNames}
          query={folder.query ?? ""}
        />
      ) : null}

      {isTrashView && !showVaultSetup ? <TrashRetentionNote /> : null}

      {showVaultSetup ? <VaultSetupState /> : null}

      {showsResultCount ? (
        <SearchResultsSummary
          exactCount={exactCount}
          hasMore={cardsHaveMore}
          onShowRelatedChange={setShowRelated}
          relatedCount={relatedCount}
          showRelated={showRelated}
        />
      ) : null}

      {/* Empty, so hidden, while the vault is set up. */}
      <PinnedStrip {...gridHandlers} {...pinned.strip} />

      {!showVaultSetup && displayCards.length > 0 && (
        <MasonryGrid
          addCardForm={
            // Hidden during a search, so the results start at the top.
            hasNoSearchFilters &&
            !(
              showTrashOnly ||
              showArchivedOnly ||
              view === "favorites" ||
              isFolderView
            )
              ? addCardForm
              : undefined
          }
          addToFolder={gridAddToFolder}
          filteredCards={displayCards}
          folder={gridFolder}
          hasMore={cardsHaveMore}
          isLoadingMore={cardsLoadingMore}
          {...gridHandlers}
          ref={gridRef}
          resetKey={resetKey}
          view={gridView}
        />
      )}

      {/* No auth gate: the server never knows the client's auth state, and the
          queries already render loading until they have cards. */}
      {!showVaultSetup && displayCards.length === 0 ? (
        <CardsEmptyState
          folder={folder}
          hasNoFilters={hasNoFilters}
          hasNoSearchFilters={hasNoSearchFilters}
          hiddenCardsHint={hiddenCardsHint}
          isFolderView={isFolderView}
          isLoading={
            (isFolderView && folder === undefined) ||
            cardsPending ||
            isSeekingFirstMatch ||
            searchController.isSearchPending ||
            semanticSearch.isPending
          }
          listsTodo={Boolean(listsTodo)}
          noResults={{
            chips: noResultsHelp.chips,
            onClearAll: clearAllFilters,
            onSaveAsNote: searchNote.save,
            onSearchEverything:
              isFolderView || (view ?? "all") !== "all"
                ? onSearchEverything
                : undefined,
            onUseSuggestion: noResultsHelp.applySuggestion,
            query: searchTerms,
            savingNote: searchNote.saving,
            suggestion: noResultsHelp.suggestion,
            todo: Boolean(listsTodo),
          }}
          onAddCardsToFolder={onAddCardsToFolder}
          onEditSmartFolder={editSmartFolder}
          onGoToEverything={() => onNavigateView("all")}
          onOpenCard={composerHandlers.onOpenCard}
          showArchivedOnly={showArchivedOnly}
          similar={
            similarity
              ? {
                  anchorPending: similarAnchor?.status === "pending",
                  like: similarity.kind === "like",
                  outcome: semanticSearch.outcome,
                  retry: semanticSearch.retry,
                }
              : null
          }
          vaultLoading={vaultSetup === "loading"}
          view={view}
        />
      ) : null}

      {revisit.revisiting ? (
        <ConnectedRevisitDeck
          onArchive={revisit.onArchive}
          onExit={revisit.exit}
          onOpenCard={onOpenCard}
          onStartOver={revisit.startOver}
          onUnarchive={revisit.onUnarchive}
          queryArgs={isFolderView && !folder ? null : queryArgs}
        />
      ) : null}

      <ConnectedCardModal
        card={selectedCard}
        cardId={selectedCardId}
        onCancel={onCloseCard}
        onCardTypeClick={handleCardTypeClick}
        onInvalidCard={handleInvalidSelectedCard}
        onMoreLikeThis={handleMoreLikeThis}
        onOpenCard={onSwitchCard}
        onStep={stepping.onStep}
        onTagClick={handleTagClick}
        open={!!selectedCardId}
        openOrigin={
          openOrigin?.cardId === selectedCardId ? openOrigin.origin : undefined
        }
        returnFocus={revisit.revisiting ? focusRevisitDeck : returnFocusToGrid}
        steps={stepping.steps}
      />

      <FolderNameDialog
        focusQuery={folderDialog?.mode === "edit" && folderDialog.focusQuery}
        folder={folderDialog?.mode === "edit" ? folder : null}
        onOpenChange={(open) => {
          if (!open) {
            setFolderDialog(null);
          }
        }}
        onSaved={(saved) => {
          if (folderDialog?.mode !== "save") {
            return;
          }
          toast.success(
            t("savedSmartFolder", { name: clipFolderName(saved.name) }),
            {
              description: t("savedSmartFolderDescription"),
              action: {
                label: t("open"),
                onClick: () => onOpenFolder(saved.id),
              },
            }
          );
        }}
        open={folderDialog !== null}
        query={folderDialog?.mode === "save" ? folderDialog.query : undefined}
        queryNote={
          folderDialog?.mode === "save" && hasUnsavableFilters
            ? t("unsavableFilters")
            : undefined
        }
      />

      <TagManagementModal
        aiTags={tagManagementCard?.aiTags || []}
        editor={tagEditor}
        onOpenChange={(open) => {
          if (!open) {
            setTagManagementCardId(null);
          }
        }}
        open={!!tagManagementCardId}
        userTags={tagManagementCard?.tags || []}
      />
    </>
  );

  return <div className="relative">{content}</div>;
}
