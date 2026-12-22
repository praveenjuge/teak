import type { Id } from "@teak/api/appApi/model";
import { useTranslations } from "@teak/i18n/react";
import { parseSearchQuery } from "@teak/shared";
import { captureEvent } from "@teak/shared/analytics";
import { Effect } from "effect";
import type { ReactNode } from "react";
import {
  Suspense,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { PageHeader, PageTitle } from "@/components/app-shell/PageHeader";
import type { CardWithUrls } from "@/components/cards";
import { CardsGridSkeleton } from "@/components/feedback/CardSkeleton";
import { VaultSetupState } from "@/components/feedback/VaultSetupState";
import { AddCardForm } from "@/components/forms";
import { AddCardButton } from "@/components/forms/AddCardActions";
import { useSaveSearchAsNote } from "@/components/forms/useSaveNote";
import { MasonryGrid, type MasonryGridHandle } from "@/components/grids";
import { CardsSearchHeader } from "@/components/search";
import { EffectView } from "@/components/ui/EffectView";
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
import { lazyWithPreload } from "@/lib/lazyWithPreload";
import { cardQueries, keepSamePage, libraryCards } from "@/lib/queries/cards";
import { folderQueries } from "@/lib/queries/folders";
import { fire } from "@/lib/scoped";
import { noPendingUploads, pendingUploads } from "@/lib/upload/pendingUploads";
import { LazyConnectedCardModal as ConnectedCardModal } from "../components/card-modal/LazyCardModal";
import { EmptyTrashButton } from "../components/cards/EmptyTrashButton";
import { TrashRetentionNote } from "../components/cards/TrashRetentionNote";
import type { CardOpenOrigin } from "../components/cards/types";
import {
  FolderNameDialog,
  TagManagementModal,
} from "../components/lazyDialogs";
import { PinnedStrip } from "../components/pinned";
import { focusRevisitDeck } from "../components/revisit/focusRevisitDeck";
import { LazyRevisitDeck } from "../components/revisit/LazyRevisitDeck";
import { type GridCardAction, useCardActions } from "../hooks/useCardActions";
import type { CloseCardOptions } from "../hooks/useCardQueryParamState";
import { useCardStepping } from "../hooks/useCardStepping";
import { useCardTagEditor } from "../hooks/useCardTagEditor";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { useFirstGridPageTiming } from "../hooks/useFirstGridPageTiming";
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

// Populated libraries don't need the empty-state renderer on first load.
const CardsEmptyState =
  import.meta.env.SSR || process.env.NODE_ENV === "test"
    ? (await import("./CardsEmptyState")).CardsEmptyState
    : lazyWithPreload(
        Effect.map(
          Effect.tryPromise(() => import("./CardsEmptyState")),
          (module) => module.CardsEmptyState
        )
      );

const FolderPageTitle =
  import.meta.env.SSR || process.env.NODE_ENV === "test"
    ? (await import("@/components/folders/FolderPageTitle")).FolderPageTitle
    : lazyWithPreload(
        Effect.map(
          Effect.tryPromise(
            () => import("@/components/folders/FolderPageTitle")
          ),
          (module) => module.FolderPageTitle
        )
      );

const SmartFolderQuery =
  import.meta.env.SSR || process.env.NODE_ENV === "test"
    ? (await import("@/components/folders/SmartFolderQuery")).SmartFolderQuery
    : lazyWithPreload(
        Effect.map(
          Effect.tryPromise(
            () => import("@/components/folders/SmartFolderQuery")
          ),
          (module) => module.SmartFolderQuery
        )
      );

const RelatedResultsToggle =
  import.meta.env.SSR || process.env.NODE_ENV === "test"
    ? (await import("@/components/search/RelatedResultsToggle"))
        .RelatedResultsToggle
    : lazyWithPreload(
        Effect.map(
          Effect.tryPromise(
            () => import("@/components/search/RelatedResultsToggle")
          ),
          (module) => module.RelatedResultsToggle
        )
      );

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
  onSearchUrlStateChange: (
    update: SearchUrlUpdate,
    options?: SearchUrlWriteOptions
  ) => void;
  onSwitchCard: (cardId: string) => void;
  queryRetryKey?: string;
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
  const cardsPending = cardsStatus === "pending" || isPlaceholderData;
  const cardsLoaded = cardsStatus === "success" && !isPlaceholderData;
  useFirstGridPageTiming({
    cardCount: cards.length,
    inFolder: isFolderView,
    loaded: cardsLoaded,
    searching: Boolean(searchUrlState.q),
    view,
  });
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
  const { displayCards, relatedCount, setShowRelated, showRelated } =
    useSearchResults(searchController, cards, { isPlaceholderData });
  const viewHasHiddenCards = useViewHasHiddenCards({
    asks:
      displayCards.length === 0 &&
      hasNoSearchFilters &&
      !cardsPending &&
      !(isFolderView && (folder === undefined || isSmartFolder)),
    folderId: folder?.id as Id<"folders"> | undefined,
    view: (view ?? "all") === "all" && showArchivedOnly ? "archive" : view,
  });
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
      <Suspense fallback={<PageTitle>{folder?.name}</PageTitle>}>
        <FolderPageTitle
          folder={folder}
          onEditFolder={editFolder}
          onEditSearch={editSmartFolder}
        />
      </Suspense>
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
  const showsRelatedToggle =
    !showVaultSetup &&
    (isSmartFolder || !hasNoSearchFilters) &&
    relatedCount > 0 &&
    !cardsPending;

  // The library's own view: the composer, and files on their way up.
  const showsNewCards =
    hasNoSearchFilters &&
    !(
      showTrashOnly ||
      showArchivedOnly ||
      view === "favorites" ||
      isFolderView
    );
  const uploads = useSyncExternalStore(
    pendingUploads.subscribe,
    pendingUploads.snapshot,
    noPendingUploads
  );
  const gridCards = useMemo(() => {
    if (!showsNewCards || uploads.length === 0) {
      return displayCards;
    }
    // A made card replaces its placeholder as soon as it shows.
    const shownIds = new Set(displayCards.map((card) => card.id));
    const waiting = uploads.filter(
      (upload) => !(upload.cardId && shownIds.has(upload.cardId))
    );
    return [...waiting.map((upload) => upload.card), ...displayCards];
  }, [displayCards, showsNewCards, uploads]);
  const content = (
    <>
      {folderMissing ? (
        <PageHeader leading={headerLeading} title={title} />
      ) : (
        <CardsSearchHeader
          {...searchBarProps}
          HeaderActions={isTrashView ? <EmptyTrashButton /> : <AddCardButton />}
          leading={headerLeading}
          lockedChips={
            folder && isSmartFolder ? (
              <Suspense fallback={null}>
                <SmartFolderQuery
                  className="max-w-[45%] shrink-0"
                  folderNames={folderNames}
                  inline
                  query={folder.query ?? ""}
                />
              </Suspense>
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
        <Suspense fallback={<div aria-hidden className="mb-3 h-6 sm:hidden" />}>
          <SmartFolderQuery
            className="mb-3 sm:hidden"
            folderNames={folderNames}
            query={folder.query ?? ""}
          />
        </Suspense>
      ) : null}

      {isTrashView && !showVaultSetup ? <TrashRetentionNote /> : null}

      {showVaultSetup ? (
        <EffectView component={VaultSetupState} props={{}} />
      ) : null}

      {showsRelatedToggle ? (
        <Suspense fallback={<div aria-hidden className="mb-3 h-7" />}>
          <RelatedResultsToggle
            onShowRelatedChange={setShowRelated}
            showRelated={showRelated}
          />
        </Suspense>
      ) : null}

      {/* Empty, so hidden, while the vault is set up. */}
      <PinnedStrip {...gridHandlers} {...pinned.strip} />

      {!showVaultSetup && gridCards.length > 0 && (
        <MasonryGrid
          addCardForm={showsNewCards ? addCardForm : undefined}
          addToFolder={gridAddToFolder}
          filteredCards={gridCards}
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
      {!showVaultSetup && gridCards.length === 0 ? (
        <Suspense fallback={<CardsGridSkeleton />}>
          <CardsEmptyState
            folder={folder}
            hasNoFilters={hasNoFilters}
            hasNoSearchFilters={hasNoSearchFilters}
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
              hasFilters: noResultsHelp.hasFilters,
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
            viewHasHiddenCards={viewHasHiddenCards}
          />
        </Suspense>
      ) : null}

      {revisit.revisiting ? (
        <LazyRevisitDeck
          onArchive={revisit.onArchive}
          onExit={revisit.exit}
          onOpenCard={onOpenCard}
          onStartOver={revisit.startOver}
          onUnarchive={revisit.onUnarchive}
          open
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
