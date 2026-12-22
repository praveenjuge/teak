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
  useState,
  useSyncExternalStore,
} from "react";
import { PageHeader, PageTitle } from "@/components/app-shell/PageHeader";
import type { CardWithUrls } from "@/components/cards";
import { AddCardButton } from "@/components/forms/AddCardActions";
import { makeGridFocus } from "@/components/grids/gridFocus";
import type { EmptyLibraryEvent } from "@/components/library/EmptyLibrary";
import { emptyOf } from "@/components/library/emptyState";
import {
  LibraryBody,
  type LibraryBodyEvent,
} from "@/components/library/LibraryBody";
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
import { useScopedLayout } from "@/lib/scoped";
import { noPendingUploads, pendingUploads } from "@/lib/upload/pendingUploads";
import { LazyConnectedCardModal as ConnectedCardModal } from "../components/card-modal/LazyCardModal";
import { EmptyTrashButton } from "../components/cards/TrashControls";
import {
  type CardOpenOrigin,
  isOptimisticCard,
} from "../components/cards/types";
import {
  FolderNameDialog,
  TagManagementModal,
} from "../components/lazyDialogs";
import { focusRevisitDeck } from "../components/revisit/focusRevisitDeck";
import { LazyRevisitDeck } from "../components/revisit/LazyRevisitDeck";
import { useCardActions } from "../hooks/useCardActions";
import type { CloseCardOptions } from "../hooks/useCardQueryParamState";
import { useCardStepping } from "../hooks/useCardStepping";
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
  const [gridFocus] = useState(makeGridFocus);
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
    () => (addToFolder ? { id: addToFolder.id, name: addToFolder.name } : null),
    [addToFolder]
  );
  const gridFolder = useMemo(
    () =>
      folder && !isSmartFolder ? { id: folder.id, name: folder.name } : null,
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
    pinnedCards: pinned.cards,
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

  const handlers = useStableHandlers({ onOpenCard });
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
  useScopedLayout(
    () =>
      Effect.sync(() =>
        gridFocus.shows(
          gridCards
            .map((card) => card.id as string)
            .filter((cardId) => !isOptimisticCard(cardId))
        )
      ),
    [gridCards, gridFocus]
  );

  const smartQuery = useMemo(
    () => (isSmartFolder ? { folderNames, query: folder?.query ?? "" } : null),
    [folder?.query, folderNames, isSmartFolder]
  );
  const savesNote = !(
    showTrashOnly ||
    showArchivedOnly ||
    view === "favorites" ||
    isFolderView
  );
  const body = {
    empty: emptyOf({
      folder,
      hasNoFilters,
      hasNoSearchFilters,
      hidden: viewHasHiddenCards,
      inFolder: isFolderView,
      loading:
        (isFolderView && folder === undefined) ||
        cardsPending ||
        isSeekingFirstMatch ||
        searchController.isSearchPending ||
        semanticSearch.isPending,
      results: {
        canSearchEverything: isFolderView || (view ?? "all") !== "all",
        chips: noResultsHelp.chips.map(({ key, label }) => ({ key, label })),
        hasFilters: noResultsHelp.hasFilters,
        noteText: savesNote ? noResultsHelp.noteText : null,
        query: searchTerms,
        suggestion: noResultsHelp.suggestion,
        todo: Boolean(listsTodo),
      },
      showsArchive: showArchivedOnly,
      similar: similarity
        ? {
            like: similarity.kind === "like",
            outcome:
              similarAnchor?.status === "pending"
                ? "pending"
                : semanticSearch.outcome,
          }
        : null,
      vaultLoading: vaultSetup === "loading",
      view: view ?? "all",
    }),
    grid: {
      addToFolder: gridAddToFolder,
      cards: gridCards as CardWithUrls[],
      folder: gridFolder,
      hasMore: cardsHaveMore,
      loadingMore: cardsLoadingMore,
      resetKey,
      view: gridView,
    },
    onOpenCard: handlers.onOpenCard,
    // Empty, so hidden, while the vault is set up.
    pinned: pinned.cards as CardWithUrls[],
    related: showsRelatedToggle ? showRelated : null,
    settingUp: showVaultSetup,
    showsComposer: showsNewCards,
    smartQuery,
    trash: isTrashView,
  };
  const onBodyEvent = (event: LibraryBodyEvent) => {
    switch (event._tag) {
      case "Opened":
        if (event.fromGrid) {
          gridFocus.opened();
        }
        handleCardClick(event.card, event.from ?? undefined);
        break;
      case "EditedTags":
        setTagManagementCardId(event.card.id);
        break;
      case "LeftFolder":
        if (addToFolder) {
          onAddToFolderDone(addToFolder.id, event.added);
        }
        break;
      case "NeededMore":
        requestMoreCards();
        break;
      case "ToggledRelated":
        setShowRelated(!showRelated);
        break;
      default:
        onEmptyEvent(event.event);
    }
  };
  const onEmptyEvent = (event: typeof EmptyLibraryEvent.Type) => {
    switch (event._tag) {
      case "AddedCards":
        onAddCardsToFolder(event.folderId);
        break;
      case "EditedSmartFolder":
        editSmartFolder();
        break;
      case "Retried":
        semanticSearch.retry();
        break;
      case "WentToEverything":
        onNavigateView("all");
        break;
      case "ClearedSearch":
        clearAllFilters();
        break;
      case "RemovedChip":
        noResultsHelp.chips.find(({ key }) => key === event.key)?.onRemove();
        break;
      case "SearchedEverything":
        onSearchEverything();
        break;
      default:
        noResultsHelp.applySuggestion(event.search);
    }
  };

  return (
    <div className="relative">
      {folderMissing ? (
        <PageHeader leading={headerLeading} title={title} />
      ) : (
        <CardsSearchHeader
          {...searchBarProps}
          HeaderActions={
            isTrashView ? (
              <EffectView component={EmptyTrashButton} props={{}} />
            ) : (
              <AddCardButton />
            )
          }
          leading={headerLeading}
          lockedQuery={
            folder && isSmartFolder
              ? { folderNames, query: folder.query ?? "" }
              : undefined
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

      <EffectView component={LibraryBody} onEmit={onBodyEvent} props={body} />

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
        returnFocus={revisit.revisiting ? focusRevisitDeck : gridFocus.returnTo}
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
        card={tagManagementCard}
        onOpenChange={(open) => {
          if (!open) {
            setTagManagementCardId(null);
          }
        }}
        open={!!tagManagementCardId}
      />
    </div>
  );
}
