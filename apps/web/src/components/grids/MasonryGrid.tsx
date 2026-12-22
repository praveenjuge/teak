import { useTranslations } from "@teak/i18n/react";
import type { BulkCardAction } from "@teak/shared/bulkCardActions";
import { Effect } from "effect";
import type { KeyboardEvent, ReactNode, Ref } from "react";
import {
  memo,
  Suspense,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CardWithUrls } from "@/components/cards";
import { cardElement, cardIdOf } from "@/components/cards";
import { EffectView } from "@/components/ui/EffectView";
import { toast } from "@/components/ui/toast";
import type { ClientCard } from "@/lib/cardTypes";
import { fire, observeResize, useScoped, useScopedLayout } from "@/lib/scoped";
import { cn } from "@/lib/utils";
import type {
  CardGridSource,
  GridCardAction,
  RunBulkCardAction,
} from "../../hooks/useCardActions";
import { useKeyboardShortcuts } from "../../hooks/useKeyboardShortcuts";
import {
  allFavorited,
  type BulkFolderTarget,
  collectCardLinks,
} from "../../lib/bulkCardActions";
import type {
  CardActionId,
  CardView,
  SelectionAction,
} from "../../lib/cardActions";
import { nearestRemainingCardIds } from "../../lib/cardNeighbors";
import { copyText } from "../../lib/clipboard";
import { gridKeyAction } from "../../lib/gridKeys";
import { lazyWithPreload } from "../../lib/lazyWithPreload";
import { CARD_ID_ATTRIBUTE } from "../cards/cardElement";
import { type CardOpenOrigin, isOptimisticCard } from "../cards/types";
import {
  BulkTagsDialog,
  CardFoldersDialog,
  ConfirmDialog,
  EditLinkDialog,
  FolderPickerDialog,
} from "../lazyDialogs";
import type { BulkBarFolder } from "../selection/BulkActionBar";
import { CardGrid, type CardGridEvent, GRID_BATCH } from "./CardGrid";
import { GRID_COLUMNS_TEMPLATE, GRID_GUTTER } from "./gridColumns";
import { useBulkDeleteForever, useSelectAllCards } from "./gridSelection";
import { focusCard } from "./gridTracker";

const BulkActionBar = lazyWithPreload(
  Effect.map(
    Effect.tryPromise(() => import("../selection/BulkActionBar")),
    (module) => module.BulkActionBar
  )
);

/** The empty composer: the server draws the grid around it. */
const COMPOSER_MIN_HEIGHT = 144;
const COPY_LINKS_TOAST_ID = "copy-links";
const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

export interface MasonryGridHandle {
  returnFocusTo: (cardId: string) => boolean;
}

export interface MasonryGridProps {
  addCardForm?: ReactNode;
  addToFolder?: BulkBarFolder;
  filteredCards: ClientCard[];
  folder?: BulkBarFolder;
  hasMore?: boolean;
  isLoadingMore?: boolean;
  onAddToFolderDone?: (added: boolean) => void;
  onBulkAction?: RunBulkCardAction;
  onCardAction?: (
    action: GridCardAction,
    card: ClientCard,
    source: CardGridSource
  ) => void;
  onCardClick: (card: CardWithUrls, origin?: CardOpenOrigin) => void;
  onDeleteForever?: (
    cardIds: string[]
  ) => Effect.Effect<{ failedIds: readonly string[] }>;
  onLoadMore?: () => void;
  ref?: Ref<MasonryGridHandle>;
  resetKey: string;
  view?: CardView;
}

export const MasonryGrid = memo(function MasonryGrid({
  addToFolder,
  folder,
  onAddToFolderDone,
  filteredCards,
  view = "library",
  addCardForm,
  onCardAction,
  onCardClick,
  onBulkAction,
  onDeleteForever,
  ref,
  resetKey,
  onLoadMore,
  hasMore = false,
  isLoadingMore = false,
}: MasonryGridProps) {
  const t = useTranslations("grids.masonry");
  const tDialog = useTranslations("cards.deleteForeverDialog");
  const inTrash = view === "trash";

  const [isSelectionMode, setIsSelectionMode] = useState<boolean>(false);
  const [selectedCardIds, setSelectedCardIds] = useState<Set<string>>(
    new Set()
  );
  const [pendingPermanentDeleteId, setPendingPermanentDeleteId] = useState<
    string | null
  >(null);
  const [tagsDialogMode, setTagsDialogMode] = useState<"add" | "remove" | null>(
    null
  );
  const [isBulkBusy, setIsBulkBusy] = useState(false);
  const [folderPickerMode, setFolderPickerMode] = useState<
    "add" | "move" | null
  >(null);
  const [foldersCardId, setFoldersCardId] = useState<string | null>(null);
  const [editLinkCardId, setEditLinkCardId] = useState<string | null>(null);
  const keepSelectionMode = Boolean(addToFolder);
  const addToFolderId = addToFolder?.id;
  useScoped(
    () =>
      Effect.sync(() => {
        if (addToFolderId) {
          setIsSelectionMode(true);
          setSelectedCardIds(new Set());
        }
      }),
    [addToFolderId]
  );
  const visibleRef = useRef(Math.min(GRID_BATCH, filteredCards.length));
  const gridRef = useRef<HTMLDivElement | null>(null);
  const openedFromGridRef = useRef<boolean>(false);

  const cardIds = useMemo(
    () =>
      filteredCards
        .map((card) => card.id as string)
        .filter((cardId) => !isOptimisticCard(cardId)),
    [filteredCards]
  );
  const shownIds = useCallback(
    () =>
      filteredCards
        .slice(0, visibleRef.current)
        .map((card) => card.id as string)
        .filter((cardId) => !isOptimisticCard(cardId)),
    [filteredCards]
  );
  useSelectAllCards(isSelectionMode, shownIds, setSelectedCardIds);

  const cardOrderRef = useRef<{ current: string[]; previous: string[] }>({
    current: [],
    previous: [],
  });
  // Recorded after commit, so a render React throws away never counts.
  useScopedLayout(
    () =>
      Effect.sync(() => {
        if (!sameOrder(cardOrderRef.current.current, cardIds)) {
          cardOrderRef.current = {
            current: cardIds,
            previous: cardOrderRef.current.current,
          };
        }
      }),
    [cardIds]
  );

  useKeyboardShortcuts(
    useMemo(() => {
      const nothingFocused = () =>
        document.activeElement === null ||
        document.activeElement === document.body;
      const enterGrid = () => {
        const element = gridRef.current?.querySelector<HTMLElement>(
          `[${CARD_ID_ATTRIBUTE}][tabindex="0"]`
        );
        if (element) {
          focusCard(element);
        }
      };
      return [
        { keys: "j", run: enterGrid, when: nothingFocused },
        { keys: "k", run: enterGrid, when: nothingFocused },
      ];
    }, [])
  );

  useImperativeHandle(
    ref,
    () => ({
      returnFocusTo: (cardId: string) => {
        if (!openedFromGridRef.current) {
          return false;
        }
        openedFromGridRef.current = false;
        const { current, previous } = cardOrderRef.current;
        const element =
          cardElement(gridRef.current, cardId) ??
          nearestRemainingCardIds(previous, current, cardId)
            .map((id) => cardElement(gridRef.current, id))
            .find((found) => found !== null);
        if (!element) {
          return false;
        }
        focusCard(element);
        return true;
      },
    }),
    []
  );

  const enterSelectionMode = useCallback((...cardIds: string[]) => {
    setIsSelectionMode(true);
    if (cardIds.length > 0) {
      setSelectedCardIds(new Set(cardIds));
    }
  }, []);
  const exitSelectionMode = useCallback(() => {
    setIsSelectionMode(false);
    setSelectedCardIds(new Set());
  }, []);

  const toggleCardSelection = useCallback(
    (cardId: string) => {
      setSelectedCardIds((prev) => {
        const newSelected = new Set(prev);
        if (newSelected.has(cardId)) {
          newSelected.delete(cardId);
        } else {
          newSelected.add(cardId);
        }

        if (newSelected.size === 0 && !keepSelectionMode) {
          setIsSelectionMode(false);
        }

        return newSelected;
      });
    },
    [keepSelectionMode]
  );

  const cancelSelection = useCallback(() => {
    exitSelectionMode();
    if (addToFolder) {
      onAddToFolderDone?.(false);
    }
  }, [addToFolder, exitSelectionMode, onAddToFolderDone]);

  const handleCardClick = useCallback(
    (card: CardWithUrls, origin?: CardOpenOrigin) => {
      if (isSelectionMode) {
        toggleCardSelection(card.id);
      } else {
        openedFromGridRef.current = true;
        onCardClick(card, origin);
      }
    },
    [isSelectionMode, onCardClick, toggleCardSelection]
  );

  const runCardAction = useCallback(
    (action: CardActionId, card: ClientCard, source: CardGridSource) => {
      if (action === "select") {
        if (isSelectionMode) {
          toggleCardSelection(card.id);
        } else {
          enterSelectionMode(card.id);
        }
      } else if (action === "deleteForever") {
        setPendingPermanentDeleteId(card.id);
      } else if (action !== "done" && action !== "copy") {
        onCardAction?.(action, card, source);
      }
    },
    [enterSelectionMode, isSelectionMode, onCardAction, toggleCardSelection]
  );
  const foldersCardFolderIds = useMemo(
    () =>
      (filteredCards.find((card) => card.id === foldersCardId)?.folderIds ??
        []) as string[],
    [filteredCards, foldersCardId]
  );

  const editLinkCard = useMemo(() => {
    const card = filteredCards.find(({ id }) => id === editLinkCardId);
    return card?.url ? { id: card.id, url: card.url } : null;
  }, [editLinkCardId, filteredCards]);

  const selectedCards = useMemo(
    () => filteredCards.filter((card) => selectedCardIds.has(card.id)),
    [filteredCards, selectedCardIds]
  );
  const allSelectedFavorited = allFavorited(selectedCards);

  const selectionTags = useMemo(() => {
    const byName = new Map<string, string>();
    for (const card of selectedCards) {
      for (const tag of [...(card.tags ?? []), ...(card.aiTags ?? [])]) {
        if (!byName.has(tag.toLowerCase())) {
          byName.set(tag.toLowerCase(), tag);
        }
      }
    }
    return Array.from(byName.values())
      .sort((left, right) => left.localeCompare(right))
      .slice(0, 40);
  }, [selectedCards]);

  const runBulk = useCallback(
    (
      action: BulkCardAction,
      options: { folder?: BulkFolderTarget; tags?: string[] } = {}
    ) => {
      const cardIds = Array.from(selectedCardIds);
      if (!onBulkAction || cardIds.length === 0 || isBulkBusy) {
        return;
      }
      setIsBulkBusy(true);
      const priorFolderIds = options.folder
        ? new Map(
            selectedCards.map((card) => [
              card.id as string,
              (card.folderIds ?? []) as string[],
            ])
          )
        : undefined;
      fire(
        onBulkAction(action, cardIds, { ...options, priorFolderIds }).pipe(
          Effect.tap(({ failedIds }) =>
            Effect.sync(() => {
              if (failedIds.length === 0) {
                exitSelectionMode();
                if (addToFolder) {
                  onAddToFolderDone?.(true);
                }
              } else {
                enterSelectionMode(...failedIds);
              }
            })
          ),
          Effect.ensuring(Effect.sync(() => setIsBulkBusy(false)))
        )
      );
    },
    [
      addToFolder,
      enterSelectionMode,
      exitSelectionMode,
      isBulkBusy,
      onAddToFolderDone,
      onBulkAction,
      selectedCardIds,
      selectedCards,
    ]
  );

  const pickFolder = useCallback(
    (picked: { id: string; name: string }) => {
      if (folderPickerMode === "move") {
        runBulk("moveToFolder", {
          folder: {
            folderId: picked.id,
            folderName: picked.name,
            ...(folder
              ? { fromFolderId: folder.id, fromFolderName: folder.name }
              : {}),
          },
        });
        return;
      }
      runBulk("addToFolder", {
        folder: { folderId: picked.id, folderName: picked.name },
      });
    },
    [folder, folderPickerMode, runBulk]
  );

  const bulkDeleteForever = useBulkDeleteForever((cardIds) => {
    exitSelectionMode();
    return onDeleteForever?.(cardIds);
  }, enterSelectionMode);
  const requestBulkDeleteForever = bulkDeleteForever.request;

  const handleBulkAction = useCallback(
    (action: SelectionAction) => {
      if (action === "deleteForever") {
        requestBulkDeleteForever(Array.from(selectedCardIds));
        return;
      }
      if (action === "addTags" || action === "removeTags") {
        setTagsDialogMode(action === "addTags" ? "add" : "remove");
        return;
      }
      if (action === "addToFolder" && addToFolder) {
        runBulk("addToFolder", {
          folder: { folderId: addToFolder.id, folderName: addToFolder.name },
        });
        return;
      }
      if (action === "addToFolder" || action === "moveToFolder") {
        setFolderPickerMode(action === "addToFolder" ? "add" : "move");
        return;
      }
      if (action === "removeFromFolder") {
        if (folder) {
          runBulk("removeFromFolder", {
            folder: { folderId: folder.id, folderName: folder.name },
          });
        }
        return;
      }
      if (action === "copyLinks") {
        const links = collectCardLinks(selectedCards);
        if (links.length === 0) {
          toast(t("noLinks"), { id: COPY_LINKS_TOAST_ID });
          return;
        }
        fire(
          copyText(
            links.join("\n"),
            {
              copied: t("copiedLinks", { count: links.length }),
              failed: t("copyLinksFailed"),
            },
            COPY_LINKS_TOAST_ID
          )
        );
        return;
      }
      runBulk(action);
    },
    [
      addToFolder,
      folder,
      requestBulkDeleteForever,
      runBulk,
      selectedCardIds,
      selectedCards,
      t,
    ]
  );

  const confirmPermanentDelete = useCallback(() => {
    if (pendingPermanentDeleteId && onDeleteForever) {
      fire(onDeleteForever([pendingPermanentDeleteId]));
    }
    setPendingPermanentDeleteId(null);
  }, [onDeleteForever, pendingPermanentDeleteId]);

  const removeCardFromFolder = useMemo(() => {
    if (!(folder && onBulkAction)) {
      return;
    }
    return (cardId: string) => {
      fire(
        onBulkAction("removeFromFolder", [cardId], {
          folder: { folderId: folder.id, folderName: folder.name },
          priorFolderIds: new Map([[cardId, [folder.id]]]),
        })
      );
    };
  }, [folder, onBulkAction]);

  const handleGridEvent = (event: typeof CardGridEvent.Type) => {
    if (event._tag === "Grew") {
      visibleRef.current = event.visible;
      return;
    }
    if (event._tag === "NeededMore") {
      onLoadMore?.();
      return;
    }
    const { card } = event;
    switch (event.event._tag) {
      case "Pressed":
        handleCardClick(card, event.event.from ?? undefined);
        break;
      case "Acted":
        runCardAction(
          event.event.action,
          card as unknown as ClientCard,
          "grid"
        );
        break;
      case "EditedFolders":
        setFoldersCardId(card.id);
        break;
      case "EditedLink":
        setEditLinkCardId(card.id);
        break;
      default:
        removeCardFromFolder?.(card.id);
    }
  };

  // The composer stays its own element over the cell the grid keeps for it,
  // so nothing the grid does takes its focus or its text.
  const composerRef = useRef<HTMLDivElement | null>(null);
  const [composerHeight, setComposerHeight] = useState(COMPOSER_MIN_HEIGHT);
  const showsComposer = Boolean(addCardForm) && !inTrash;
  useScopedLayout(() => {
    const composer = composerRef.current;
    return composer && showsComposer
      ? observeResize(composer, () =>
          setComposerHeight(composer.getBoundingClientRect().height)
        )
      : Effect.void;
  }, [showsComposer]);
  const folderId = (removeCardFromFolder && folder?.id) ?? null;
  const selected = useMemo(() => [...selectedCardIds], [selectedCardIds]);

  const handleGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const cardId = cardIdOf(target);
    if (
      !cardId ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return;
    }
    const card = filteredCards.find((candidate) => candidate.id === cardId);
    const action = gridKeyAction(
      event.key.length === 1 ? event.key.toLowerCase() : event.key,
      {
        addToFolder: Boolean(addToFolder),
        allSelectedFavorited,
        hasSelection:
          isSelectionMode && selectedCardIds.size > 0 && Boolean(onBulkAction),
        isSelectionMode,
        view,
      },
      card ?? {}
    );
    if (!(action && card) || action.type === "move" || event.repeat) {
      return;
    }
    if (action.type === "blocked") {
      event.preventDefault();
    } else if (action.type === "selection") {
      event.preventDefault();
      handleBulkAction(action.action);
    } else if (action.type === "cancelSelection") {
      event.preventDefault();
      cancelSelection();
    } else {
      event.preventDefault();
      runCardAction(action.action, card, "shortcut");
    }
  };

  const bulkActionBar: ReactNode =
    onBulkAction && isSelectionMode ? (
      <Suspense fallback={null}>
        <BulkActionBar
          addToFolder={addToFolder}
          allFavorited={allSelectedFavorited}
          folder={folder}
          isBusy={isBulkBusy}
          onAction={handleBulkAction}
          onCancel={cancelSelection}
          selectedCount={selectedCardIds.size}
          view={view}
        />
      </Suspense>
    ) : null;

  return (
    <>
      {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: keys reach this wrapper from the focused card, which is the interactive element */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: as above */}
      <div
        className={cn("relative", isSelectionMode && "select-none")}
        data-slot="card-grid"
        onKeyDown={handleGridKeyDown}
        ref={gridRef}
      >
        {showsComposer ? (
          <div
            className="pointer-events-none absolute inset-x-0 top-0 z-1 grid items-start"
            style={{
              gap: GRID_GUTTER,
              gridTemplateColumns: GRID_COLUMNS_TEMPLATE,
            }}
          >
            <div className="pointer-events-auto" ref={composerRef}>
              {addCardForm}
            </div>
          </div>
        ) : null}
        <EffectView
          component={CardGrid}
          onEmit={handleGridEvent}
          props={{
            cards: filteredCards as CardWithUrls[],
            composerHeight: showsComposer ? composerHeight : null,
            folderId,
            hasMore: Boolean(onLoadMore) && hasMore,
            loadingMore: isLoadingMore,
            resetKey,
            selected,
            selecting: isSelectionMode,
          }}
        />
      </div>
      {bulkActionBar}
      <BulkTagsDialog
        mode={tagsDialogMode ?? "add"}
        onOpenChange={(open) => {
          if (!open) {
            setTagsDialogMode(null);
          }
        }}
        onSubmit={(tags) => {
          const action = tagsDialogMode === "remove" ? "removeTags" : "addTags";
          runBulk(action, { tags });
        }}
        open={tagsDialogMode !== null}
        selectedCount={selectedCardIds.size}
        suggestions={selectionTags}
      />
      <FolderPickerDialog
        excludeFolderId={folderPickerMode === "move" ? folder?.id : undefined}
        mode={folderPickerMode ?? "add"}
        onOpenChange={(open) => {
          if (!open) {
            setFolderPickerMode(null);
          }
        }}
        onPick={pickFolder}
        open={folderPickerMode !== null}
        selectedCount={selectedCardIds.size}
      />
      <CardFoldersDialog
        cardId={foldersCardId}
        folderIds={foldersCardFolderIds}
        onOpenChange={(open) => {
          if (!open) {
            setFoldersCardId(null);
          }
        }}
        open={foldersCardId !== null}
      />
      <EditLinkDialog
        card={editLinkCard}
        onOpenChange={(open) => {
          if (!open) {
            setEditLinkCardId(null);
          }
        }}
        open={editLinkCard !== null}
      />
      <ConfirmDialog
        confirmLabel={tDialog("confirm")}
        description={tDialog("description")}
        onConfirm={confirmPermanentDelete}
        onOpenChange={(open) => {
          if (!open) {
            setPendingPermanentDeleteId(null);
          }
        }}
        open={pendingPermanentDeleteId !== null}
        title={tDialog("title")}
      />
      {bulkDeleteForever.dialog}
    </>
  );
});
