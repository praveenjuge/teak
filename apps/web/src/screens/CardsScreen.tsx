import { useAtomValue } from "@effect/atom-react";
import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import {
  type ReactNode,
  Suspense,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { PageHeader, PageTitle } from "@/components/app-shell/PageHeader";
import type { CardWithUrls } from "@/components/cards";
import { AddCardButton } from "@/components/forms/AddCardActions";
import { makeGridFocus } from "@/components/grids/gridFocus";
import type { EmptyLibraryEvent } from "@/components/library/EmptyLibrary";
import {
  LibraryBody,
  type LibraryBodyEvent,
} from "@/components/library/LibraryBody";
import { CardsSearchHeader } from "@/components/search";
import { EffectView } from "@/components/ui/EffectView";
import { toast } from "@/components/ui/toast";
import { skipToken, useAppStore, useQuery } from "@/lib/appStore";
import { useAppScoped } from "@/lib/appStore/useAppEffects";
import type { SearchUrlUpdate, SearchUrlWriteOptions } from "@/lib/cardsSearch";
import type { ClientCard } from "@/lib/cardTypes";
import { clipFolderName } from "@/lib/clipFolderName";
import { lazyWithPreload } from "@/lib/lazyWithPreload";
import { type LibraryInput, makeLibraryPage } from "@/lib/libraryPage";
import { cardQueries } from "@/lib/queries/cards";
import { useScopedLayout } from "@/lib/scoped";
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
import type { CloseCardOptions } from "../hooks/useCardQueryParamState";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { useStableHandlers } from "../hooks/useStableHandlers";
import {
  type LibraryView,
  libraryViewLabel,
  libraryViewSearchPlaceholder,
} from "../lib/libraryViews";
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
  readSearchUrlState: () => SearchUrlState;
  searchUrlState: SearchUrlState;
  selectedCardId: string | null;
  view?: LibraryView;
}

/** `lib/libraryPage` for the page, with its URL and React's own dialogs. */
function useLibraryPage(props: CardsScreenProps) {
  const store = useAppStore();
  const latest = useRef(props);
  const { addToFolderId, folderId, searchUrlState, selectedCardId } = props;
  const { view = "all" } = props;
  const input = useMemo(
    (): LibraryInput => ({
      addToFolderId,
      folderId,
      selectedCardId,
      url: searchUrlState,
      view,
    }),
    [addToFolderId, folderId, searchUrlState, selectedCardId, view]
  );
  const [page] = useState(() =>
    makeLibraryPage(store, input, () => ({
      navigateView: latest.current.onNavigateView,
      readUrl: latest.current.readSearchUrlState,
      switchCard: latest.current.onSwitchCard,
      writeUrl: latest.current.onSearchUrlStateChange,
    }))
  );
  useScopedLayout(() =>
    Effect.sync(() => {
      latest.current = props;
    })
  );
  useScopedLayout(() => Effect.sync(() => page.update(input)), [input, page]);
  useAppScoped(() => page.run, [page]);
  return { page, shown: useAtomValue(page.viewAtom) };
}

export function CardsScreen(props: CardsScreenProps) {
  const {
    folderId,
    headerLeading,
    onAddCardsToFolder,
    onAddToFolderDone,
    onCloseCard,
    onNavigateView,
    onOpenCard,
    onOpenFolder,
    onSearchEverything,
    onSwitchCard,
    selectedCardId,
    view = "all",
  } = props;
  const t = useTranslations("screens.cards");
  const tv = useTranslations("lib.libraryViews");
  const { page, shown } = useLibraryPage(props);
  const { body, cards, folder, revisit, saveableQuery, search } = shown;
  const [gridFocus] = useState(makeGridFocus);
  const [tagCardId, setTagCardId] = useState<string | null>(null);
  const [folderDialog, setFolderDialog] = useState<
    | { mode: "save"; query: string }
    | { focusQuery: boolean; mode: "edit" }
    | null
  >(null);
  const [openOrigin, setOpenOrigin] = useState<{
    cardId: string;
    origin: CardOpenOrigin;
  } | null>(null);

  // Adding or removing a tag can take the card out of this list (a hidden
  // tag, a tag filter); read it by id so the dialog never edits a stale list.
  const liveTagCard: ClientCard | null | undefined = useQuery(
    cardQueries.card(tagCardId ? { id: tagCardId } : skipToken)
  ).data;
  const tagCard =
    (liveTagCard?.id === tagCardId ? liveTagCard : null) ??
    cards.find(({ id }) => id === tagCardId) ??
    null;

  const gridCards = body.grid.cards;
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

  // The routes name each view's tab; a folder's tab takes the folder's name
  // once it loads, which the route can't know.
  let folderTabTitle: string | undefined;
  if (folderId) {
    folderTabTitle =
      folder === null
        ? t("folderNotFound")
        : (folder?.name ?? t("folderTitle"));
  }
  useDocumentTitle(folderTabTitle);

  const editFolder = useCallback(
    () => setFolderDialog({ mode: "edit", focusQuery: false }),
    []
  );
  const editSmartFolder = useCallback(
    () => setFolderDialog({ mode: "edit", focusQuery: true }),
    []
  );
  const handlers = useStableHandlers({ onOpenCard });

  const onEmptyEvent = (event: typeof EmptyLibraryEvent.Type) => {
    switch (event._tag) {
      case "AddedCards":
        onAddCardsToFolder(event.folderId);
        break;
      case "EditedSmartFolder":
        editSmartFolder();
        break;
      case "Reread":
        page.retry();
        break;
      case "Retried":
        page.retryMeaning();
        break;
      case "WentToEverything":
        onNavigateView("all");
        break;
      case "ClearedSearch":
        page.search.clear();
        break;
      case "RemovedChip":
        page.removeChip(event.key);
        break;
      case "SearchedEverything":
        onSearchEverything();
        break;
      default:
        page.search.show({ q: event.search });
    }
  };
  const onBodyEvent = (event: LibraryBodyEvent) => {
    switch (event._tag) {
      case "Opened": {
        const { card, from, fromGrid } = event;
        if (fromGrid) {
          gridFocus.opened();
        }
        setOpenOrigin(from ? { cardId: card.id, origin: from } : null);
        onOpenCard(card.id);
        break;
      }
      case "EditedTags":
        setTagCardId(event.card.id);
        break;
      case "LeftFolder":
        if (shown.addToFolder) {
          onAddToFolderDone(shown.addToFolder.id, event.added);
        }
        break;
      case "NeededMore":
        page.loadMore();
        break;
      case "ToggledRelated":
        page.toggleRelated();
        break;
      default:
        onEmptyEvent(event.event);
    }
  };

  // These close the card and change the search, so they replace the card's
  // URL: going Back would land after the search's own URL write.
  const closeForSearch = () => onCloseCard({ replace: true });
  const card = useStableHandlers({
    onInvalidCard: () => {
      onCloseCard();
      toast.error(t("cardNotFound"));
    },
    onMoreLikeThis: (cardId: string) => {
      closeForSearch();
      page.showsLike(cardId);
    },
    onTagClick: (tag: string) => {
      if (tag.trim()) {
        closeForSearch();
        page.pickTag(tag);
      }
    },
    onTypeClick: (type: string) => {
      closeForSearch();
      page.pickType(type);
    },
  });

  let title: ReactNode = <PageTitle>{libraryViewLabel(view, tv)}</PageTitle>;
  let placeholder = libraryViewSearchPlaceholder(view, tv);
  if (folderId) {
    title = (
      <Suspense fallback={<PageTitle>{folder?.name}</PageTitle>}>
        <FolderPageTitle
          folder={folder}
          onEditFolder={editFolder}
          onEditSearch={editSmartFolder}
        />
      </Suspense>
    );
    placeholder = folder
      ? t("searchFolder", { folder: clipFolderName(folder.name) })
      : t("searchThisFolder");
  }

  return (
    <div className="relative">
      {folderId && folder === null ? (
        <PageHeader leading={headerLeading} title={title} />
      ) : (
        <CardsSearchHeader
          HeaderActions={
            body.trash ? (
              <EffectView component={EmptyTrashButton} props={{}} />
            ) : (
              <AddCardButton />
            )
          }
          leading={headerLeading}
          lockedQuery={body.smartQuery ?? undefined}
          onSaveSearch={
            saveableQuery === null
              ? undefined
              : () => setFolderDialog({ mode: "save", query: saveableQuery })
          }
          onSortChange={page.sort}
          placeholder={placeholder}
          revisit={revisit.offer}
          search={page.search}
          shown={search}
          similarAnchorTitle={shown.similarTitle}
          title={title}
        />
      )}

      <EffectView
        component={LibraryBody}
        onEmit={onBodyEvent}
        props={{
          ...body,
          grid: { ...body.grid, cards: gridCards as CardWithUrls[] },
          onOpenCard: handlers.onOpenCard,
          pinned: body.pinned as CardWithUrls[],
        }}
      />

      {revisit.open ? (
        <LazyRevisitDeck
          onArchive={page.revisit.archive}
          onExit={page.revisit.exit}
          onOpenCard={onOpenCard}
          onStartOver={page.revisit.startOver}
          onUnarchive={page.revisit.unarchive}
          open
          queryArgs={revisit.queryArgs}
        />
      ) : null}

      <ConnectedCardModal
        card={shown.selectedCard}
        cardId={selectedCardId}
        onCancel={onCloseCard}
        onCardTypeClick={card.onTypeClick}
        onInvalidCard={card.onInvalidCard}
        onMoreLikeThis={card.onMoreLikeThis}
        onOpenCard={onSwitchCard}
        onStep={page.step}
        onTagClick={card.onTagClick}
        open={!!selectedCardId}
        openOrigin={
          openOrigin?.cardId === selectedCardId ? openOrigin?.origin : undefined
        }
        returnFocus={revisit.open ? focusRevisitDeck : gridFocus.returnTo}
        steps={shown.steps}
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
          folderDialog?.mode === "save" && shown.hasUnsavableFilters
            ? t("unsavableFilters")
            : undefined
        }
      />

      <TagManagementModal
        card={tagCard}
        onOpenChange={(open) => {
          if (!open) {
            setTagCardId(null);
          }
        }}
        open={!!tagCardId}
      />
    </div>
  );
}
