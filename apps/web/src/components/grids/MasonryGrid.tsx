import { Effect } from "effect";
import type { ReactNode, Ref } from "react";
import { memo, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { CardWithUrls } from "@/components/cards";
import { cardElement } from "@/components/cards";
import { EffectView } from "@/components/ui/EffectView";
import type { ClientCard } from "@/lib/cardTypes";
import { observeResize, useScopedLayout } from "@/lib/scoped";
import { useKeyboardShortcuts } from "../../hooks/useKeyboardShortcuts";
import type { CardView } from "../../lib/cardActions";
import { nearestRemainingCardIds } from "../../lib/cardNeighbors";
import { CARD_ID_ATTRIBUTE } from "../cards/cardElement";
import { type CardOpenOrigin, isOptimisticCard } from "../cards/types";
import { GRID_COLUMNS_TEMPLATE, GRID_GUTTER } from "./gridColumns";
import { focusCard } from "./gridTracker";
import { SelectableGrid, type SelectableGridEvent } from "./SelectableGrid";

/** The empty composer: the server draws the grid around it. */
const COMPOSER_MIN_HEIGHT = 144;
const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

export interface MasonryGridHandle {
  returnFocusTo: (cardId: string) => boolean;
}

interface GridFolder {
  id: string;
  name: string;
}

export interface MasonryGridProps {
  addCardForm?: ReactNode;
  addToFolder?: GridFolder;
  filteredCards: ClientCard[];
  folder?: GridFolder;
  hasMore: boolean;
  isLoadingMore: boolean;
  onAddToFolderDone: (added: boolean) => void;
  onCardClick: (card: CardWithUrls, origin?: CardOpenOrigin) => void;
  onEditTags: (cardId: string) => void;
  onLoadMore: () => void;
  ref?: Ref<MasonryGridHandle>;
  resetKey: string;
  view: CardView;
}

/** The library's grid, with the composer over the cell it keeps for it. */
export const MasonryGrid = memo(function MasonryGrid({
  addToFolder,
  folder,
  onAddToFolderDone,
  filteredCards,
  view,
  addCardForm,
  onCardClick,
  onEditTags,
  ref,
  resetKey,
  onLoadMore,
  hasMore,
  isLoadingMore,
}: MasonryGridProps) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const openedFromGridRef = useRef<boolean>(false);
  const cardIds = useMemo(
    () =>
      filteredCards
        .map((card) => card.id as string)
        .filter((cardId) => !isOptimisticCard(cardId)),
    [filteredCards]
  );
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

  const onEmit = (event: typeof SelectableGridEvent.Type) => {
    switch (event._tag) {
      case "Opened":
        openedFromGridRef.current = true;
        onCardClick(event.card, event.from ?? undefined);
        break;
      case "EditedTags":
        onEditTags(event.card.id);
        break;
      case "LeftFolder":
        onAddToFolderDone(event.added);
        break;
      default:
        onLoadMore();
    }
  };

  // The composer stays its own element over the cell the grid keeps for it,
  // so nothing the grid does takes its focus or its text.
  const composerRef = useRef<HTMLDivElement | null>(null);
  const [composerHeight, setComposerHeight] = useState(COMPOSER_MIN_HEIGHT);
  const showsComposer = Boolean(addCardForm) && view !== "trash";
  useScopedLayout(() => {
    const composer = composerRef.current;
    return composer && showsComposer
      ? observeResize(composer, () =>
          setComposerHeight(composer.getBoundingClientRect().height)
        )
      : Effect.void;
  }, [showsComposer]);

  return (
    <div className="relative" data-slot="card-grid" ref={gridRef}>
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
        component={SelectableGrid}
        onEmit={onEmit}
        props={{
          addToFolder: addToFolder ?? null,
          cards: filteredCards as CardWithUrls[],
          composerHeight: showsComposer ? composerHeight : null,
          folder: folder ?? null,
          hasMore,
          loadingMore: isLoadingMore,
          resetKey,
          view,
        }}
      />
    </div>
  );
});
