import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import type { KeyboardEvent, ReactNode } from "react";
import { useMemo, useRef, useState } from "react";
import { Pin } from "vadivam";
import { IconSvg } from "@/components/ui/IconSvg";
import type { ClientCard } from "@/lib/cardTypes";
import type {
  CardGridSource,
  GridCardAction,
} from "../../hooks/useCardActions";
import { type CardActionId, STRIP_CARD_ACTIONS } from "../../lib/cardActions";
import { type GridKeyContext, gridKeyAction } from "../../lib/gridKeys";
import { movedIds } from "../../lib/pinnedCards";
import { useScoped, whenIdle } from "../../lib/scoped";
import { Card, type CardWithUrls, cardElement } from "../cards";
import type { CardOpenOrigin } from "../cards/types";
import { CardFoldersDialog, EditLinkDialog } from "../lazyDialogs";
import { stripItemClass } from "./stripItem";

type StripCard = ClientCard;

const STRIP_KEY_CONTEXT: GridKeyContext = {
  addToFolder: false,
  allSelectedFavorited: false,
  hasSelection: false,
  isSelectionMode: false,
  view: "library",
};

type Sortable = typeof import("./SortableStrip");

let sortableModule: Sortable | null = null;
const loadSortable = Effect.tryPromise(() => import("./SortableStrip")).pipe(
  Effect.tap((loaded) =>
    Effect.sync(() => {
      sortableModule = loaded;
    })
  )
);

/**
 * Drag to reorder arrives once the browser is idle after the strip shows,
 * which keeps drag tracking out of the first load. The strip draws its cards again
 * when it arrives, and the focused card keeps focus.
 */
function useSortableLayer(shown: boolean): Sortable | null {
  const [sortable, setSortable] = useState(() => sortableModule);
  useScoped(
    () =>
      shown && !sortable
        ? whenIdle(
            loadSortable.pipe(
              Effect.tap((loaded) =>
                Effect.sync(() => keepFocus(() => setSortable(loaded)))
              )
            )
          )
        : Effect.void,
    [shown, sortable]
  );
  return sortable;
}

/** Runs `redraw`, then focuses the strip card that had focus before it. */
function keepFocus(redraw: () => void) {
  const focused = document.activeElement as HTMLElement | null;
  const strip = focused?.closest<HTMLElement>("[data-pinned-strip]");
  const cardId = focused?.dataset?.cardId;
  redraw();
  if (strip && cardId) {
    requestAnimationFrame(() =>
      cardElement(
        document.querySelector<HTMLElement>("[data-pinned-strip]"),
        cardId
      )?.focus()
    );
  }
}

export interface PinnedStripProps {
  cards: StripCard[];
  onCardAction?: (
    action: GridCardAction,
    card: StripCard,
    source: CardGridSource
  ) => void;
  onCardClick: (card: CardWithUrls, origin?: CardOpenOrigin) => void;
  onReorder: (cardIds: string[]) => void;
}

export function PinnedStrip({
  cards,
  onCardAction,
  onCardClick,
  onReorder,
}: PinnedStripProps) {
  const t = useTranslations("pinned.strip");
  const ids = useMemo(() => cards.map((card) => card.id as string), [cards]);
  const listRef = useRef<HTMLUListElement>(null);
  const [announcement, setAnnouncement] = useState("");
  const [foldersCardId, setFoldersCardId] = useState<string | null>(null);
  const [editLinkCardId, setEditLinkCardId] = useState<string | null>(null);
  const foldersCard = cards.find((card) => card.id === foldersCardId);
  const editLinkCard = cards.find((card) => card.id === editLinkCardId);
  const sortable = useSortableLayer(cards.length > 0);

  const move = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= ids.length || from === to) {
      return false;
    }
    onReorder(movedIds(ids, from, to) as string[]);
    setAnnouncement(t("moved", { position: to + 1, count: ids.length }));
    return true;
  };

  const drop = useRef(move);
  drop.current = move;
  const ready = sortable !== null && cards.length > 0;
  useScoped(() => {
    const list = listRef.current;
    return ready && list && sortable
      ? sortable.trackStrip(list, (from, to) => drop.current(from, to))
      : Effect.void;
  }, [ready, sortable]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const cardId = (event.target as HTMLElement).dataset?.cardId;
    if (!cardId || event.defaultPrevented || event.repeat) {
      return;
    }
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (
      step !== undefined &&
      event.altKey &&
      !(event.ctrlKey || event.metaKey || event.shiftKey)
    ) {
      const from = ids.indexOf(cardId);
      if (move(from, from + step)) {
        event.preventDefault();
        // Reordering moves the card's element in the page, and the browser
        // drops focus from an element it moves: give it back once moved.
        requestAnimationFrame(() =>
          cardElement(listRef.current, cardId)?.focus()
        );
      }
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    const card = cards.find((candidate) => candidate.id === cardId);
    const action =
      card &&
      gridKeyAction(
        event.key.length === 1 ? event.key.toLowerCase() : event.key,
        STRIP_KEY_CONTEXT,
        card
      );
    if (
      card &&
      action?.type === "card" &&
      STRIP_CARD_ACTIONS.has(action.action)
    ) {
      event.preventDefault();
      onCardAction?.(action.action as GridCardAction, card, "shortcut");
    }
  };

  const handleMenuAction = (action: CardActionId, card: CardWithUrls) => {
    if (STRIP_CARD_ACTIONS.has(action)) {
      onCardAction?.(
        action as GridCardAction,
        card as unknown as StripCard,
        "grid"
      );
    }
  };

  if (cards.length === 0) {
    return null;
  }

  const list = (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: keys and clicks reach the list from the focused card, which is the interactive element
    <ul
      aria-describedby="pinned-strip-help"
      aria-label={t("ariaLabel")}
      className="-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pt-1 pb-3"
      data-pinned-strip=""
      data-sortable={sortable ? "" : undefined}
      onKeyDown={handleKeyDown}
      ref={listRef}
    >
      {cards.map((card) => (
        <StripSlot id={card.id} key={card.id} sortable={sortable}>
          <Card
            actions={STRIP_CARD_ACTIONS}
            card={card as CardWithUrls}
            nativeDrag={false}
            onAction={handleMenuAction}
            onClick={onCardClick}
            onEditFolders={setFoldersCardId}
            onEditLink={setEditLinkCardId}
          />
        </StripSlot>
      ))}
    </ul>
  );

  return (
    <section
      aria-labelledby="pinned-strip-title"
      className="bg-muted/50 relative mt-3 mb-6 rounded-2xl px-4 pt-2 pb-0 sm:px-5 sm:pt-3 sm:pb-1 [&_[data-pin-mark]]:hidden"
    >
      <span
        aria-hidden
        className="bg-background text-muted-foreground absolute -top-3 left-3 flex size-6 items-center justify-center rounded-full border shadow-xs sm:left-4"
        data-pinned-badge=""
      >
        <IconSvg className="size-3" icon={Pin} />
      </span>
      <h2 className="sr-only" id="pinned-strip-title">
        {t("title")}
      </h2>
      {list}
      <p className="sr-only" id="pinned-strip-help">
        {t("instructions")}
      </p>
      <p aria-live="polite" className="sr-only" role="status">
        {announcement}
      </p>
      <CardFoldersDialog
        cardId={foldersCard ? foldersCard.id : null}
        folderIds={(foldersCard?.folderIds ?? []) as string[]}
        onOpenChange={(open) => {
          if (!open) {
            setFoldersCardId(null);
          }
        }}
        open={foldersCard !== undefined}
      />
      <EditLinkDialog
        card={
          editLinkCard?.url
            ? { id: editLinkCard.id, url: editLinkCard.url }
            : null
        }
        onOpenChange={(open) => {
          if (!open) {
            setEditLinkCardId(null);
          }
        }}
        open={Boolean(editLinkCard?.url)}
      />
    </section>
  );
}

function StripSlot({
  children,
  id,
  sortable,
}: {
  children: ReactNode;
  id: string;
  sortable: Sortable | null;
}) {
  if (sortable) {
    return <sortable.SortableItem id={id}>{children}</sortable.SortableItem>;
  }
  return (
    <li className={stripItemClass} data-pinned-card-id={id}>
      {children}
    </li>
  );
}
