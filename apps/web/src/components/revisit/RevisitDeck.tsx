import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { useMemo, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { EffectView } from "@/components/ui/EffectView";
import { Kbd } from "@/components/ui/kbd";
import { keyName } from "@/lib/appCommands";
import { skipToken, useQuery } from "@/lib/appStore";
import { isTypingTarget, REVISIT_KEYS } from "@/lib/keyboardShortcuts";
import { cardQueries } from "@/lib/queries/cards";
import { useScoped } from "@/lib/scoped";
import {
  REVISIT_DECK_SIZE,
  type RevisitCard,
  type RevisitDeck as RevisitDeckState,
} from "../../hooks/useRevisitDeck";
import { linkCardTitle } from "../../lib/cardTypes";
import { cn } from "../../lib/utils";
import { CardBody } from "../cards/CardBody";
import { getCardAccessibleLabel } from "../cards/cardAccessibleLabel";
import { mediaAspectRatio } from "../cards/cardDisplay";
import { cardTypeLabel } from "../cards/cardTypeLabel";
import { useLinkCardImage } from "../cards/linkCardImage";
import type { CardWithUrls } from "../cards/types";
import { DeckActions, DeckHeader, DeckNotice } from "./RevisitControls";

export const REVISIT_SWIPE_THRESHOLD = 96;

export type RevisitKeyAction = "archive" | "details" | "keep" | "undo";

const SPACE_CONTROL_SELECTOR =
  "button, a[href], summary, select, [role='button'], [role='link'], [role='checkbox'], [role='switch'], [role='menuitem'], [role='tab'], [role='radio'], [role='option']";

export function revisitKeyAction(event: {
  altKey: boolean;
  ctrlKey: boolean;
  key: string;
  metaKey: boolean;
  repeat: boolean;
  target?: EventTarget | null;
}): RevisitKeyAction | null {
  if (
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isTypingTarget(event.target ?? null)
  ) {
    return null;
  }
  if (
    event.key === " " &&
    event.target instanceof Element &&
    event.target.closest(SPACE_CONTROL_SELECTOR)
  ) {
    return null;
  }
  switch (event.key) {
    case "ArrowLeft":
      return "archive";
    case "ArrowRight":
      return "keep";
    case " ":
      return "details";
    default:
      break;
  }
  const letter = event.key.toLowerCase();
  if (letter === REVISIT_KEYS.archive) {
    return "archive";
  }
  if (letter === REVISIT_KEYS.keep) {
    return "keep";
  }
  return letter === REVISIT_KEYS.undo ? "undo" : null;
}

const UNDO_KEY = keyName(REVISIT_KEYS.undo);

const DECK_TILE_RATIO = 4 / 3;
const deckCardWidth = (card: CardWithUrls): string => {
  if (card.type === "image" || card.type === "video") {
    const ratio = mediaAspectRatio(
      card.fileWidth ?? undefined,
      card.fileHeight ?? undefined,
      card.type === "video" ? 16 / 9 : 4 / 3
    );
    return `min(100%, calc(var(--revisit-card-height) * ${ratio}))`;
  }
  const height =
    card.type === "link"
      ? "(var(--revisit-card-height) - 2.25rem)"
      : "var(--revisit-card-height)";
  return `min(100%, calc(${height} * ${DECK_TILE_RATIO}))`;
};

function DeckCard({ card }: { card: CardWithUrls }) {
  const { image, onImageError } = useLinkCardImage(card);
  const tLinkTitle = useTranslations("lib.linkTitle");
  const title = linkCardTitle(card, tLinkTitle);
  return (
    <div
      className="max-h-(--revisit-card-height)"
      style={{ width: deckCardWidth(card) }}
    >
      <CardBody card={card} isPriority link={{ image, onImageError, title }} />
    </div>
  );
}

interface LeavingCard {
  card: RevisitCard;
  move: "archive" | "keep";
}

export interface RevisitDeckProps {
  deck: RevisitDeckState;
  onExit: () => void;
  onOpenCard: (cardId: string) => void;
  onStartOver: () => void;
  open: boolean;
}

export function RevisitDeck({
  deck,
  onExit,
  onOpenCard,
  onStartOver,
  open,
}: RevisitDeckProps) {
  const t = useTranslations("revisit.deck");
  const tc = useTranslations("common");
  const types = useTranslations("cards.types");
  const tCardLabel = useTranslations("cards.accessibleLabel");
  const tLinkTitle = useTranslations("lib.linkTitle");
  const intlLocale = useIntlLocale();
  const savedDate = useMemo(
    () => new Intl.DateTimeFormat(intlLocale, { dateStyle: "medium" }),
    [intlLocale]
  );
  const kbd = (chunks: ReactNode) => <Kbd>{chunks}</Kbd>;
  const snapshot = deck.current;
  const live = useQuery(
    cardQueries.card(snapshot ? { id: snapshot.id as string } : skipToken)
  ).data as RevisitCard | null | undefined;
  const card = snapshot && live?.id === snapshot.id ? live : snapshot;

  const contentRef = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState<LeavingCard | null>(null);
  const shown = useRef<RevisitCard | null>(null);
  useScoped(
    () =>
      Effect.sync(() => {
        const previous = shown.current;
        shown.current = card;
        if (
          previous &&
          card &&
          previous.id !== card.id &&
          (deck.move === "archive" || deck.move === "keep")
        ) {
          setLeaving({ card: previous, move: deck.move });
        } else if (!card || deck.move === "back") {
          setLeaving(null);
        }
      }),
    [card, deck.move]
  );

  const [drag, setDrag] = useState<{ dx: number; startX: number } | null>(null);
  const dragged = useRef<boolean>(false);

  const act = (action: RevisitKeyAction) => {
    if (action === "archive") {
      void deck.archive();
    } else if (action === "keep") {
      deck.keep();
    } else if (action === "undo") {
      void deck.undo();
    } else if (snapshot) {
      onOpenCard(snapshot.id);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const action = revisitKeyAction(event);
    if (
      !action ||
      deck.status !== "ready" ||
      ((deck.done || deck.total === 0) && action !== "undo")
    ) {
      return;
    }
    event.preventDefault();
    act(action);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || deck.pending) {
      return;
    }
    dragged.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ dx: 0, startX: event.clientX });
  };
  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag) {
      return;
    }
    const dx = event.clientX - drag.startX;
    if (Math.abs(dx) > 8) {
      dragged.current = true;
    }
    setDrag({ ...drag, dx });
  };
  const handlePointerUp = () => {
    if (!drag) {
      return;
    }
    const { dx } = drag;
    setDrag(null);
    if (dx <= -REVISIT_SWIPE_THRESHOLD) {
      act("archive");
    } else if (dx >= REVISIT_SWIPE_THRESHOLD) {
      act("keep");
    }
  };

  const dragOffset = drag?.dx ?? 0;
  let swipeHint: "archive" | "keep" | null = null;
  if (dragOffset <= -REVISIT_SWIPE_THRESHOLD) {
    swipeHint = "archive";
  } else if (dragOffset >= REVISIT_SWIPE_THRESHOLD) {
    swipeHint = "keep";
  }

  let enterClass = "motion-safe:slide-in-from-bottom-2";
  if (deck.move === "back") {
    enterClass = "motion-safe:slide-in-from-left-24";
  }

  const renderBody = () => {
    if (!showActions) {
      const end = deck.total === 0 ? "empty" : "finished";
      const kind = deck.status === "ready" ? end : deck.status;
      return (
        <div className="flex w-full flex-col items-center gap-4">
          <EffectView
            component={DeckNotice}
            key={kind}
            onEmit={(action) => {
              if (action._tag === "More") {
                const next = deck.exhausted ? onStartOver : deck.more;
                next();
              } else if (action._tag === "Retry") {
                deck.retry();
              } else {
                onExit();
              }
            }}
            props={{
              kind,
              title: statusText ?? t("loadingCards"),
              retry: tc("retry"),
              done: tc("done"),
              summary: t("summary", {
                archived: deck.archived,
                kept: deck.kept,
              }),
              more: deck.exhausted
                ? t("startOver")
                : t("revisitMore", { count: REVISIT_DECK_SIZE }),
            }}
          />
          {kind === "finished" && deck.canUndo ? (
            <p className="text-muted-foreground text-xs">
              {t.rich("undoHint", { kbd, undoKey: UNDO_KEY })}
            </p>
          ) : null}
        </div>
      );
    }
    if (!card) {
      return null;
    }
    const typeLabel = cardTypeLabel(card.type, types);
    return (
      <div className="relative flex w-full max-w-md flex-col items-center">
        {leaving ? (
          <div
            aria-hidden="true"
            className={cn(
              "fade-out-0 animate-out fill-mode-forwards pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center duration-180",
              leaving.move === "archive"
                ? "motion-safe:slide-out-to-left-24"
                : "motion-safe:slide-out-to-right-24"
            )}
            key={`leaving-${leaving.card.id}`}
            onAnimationEnd={() => setLeaving(null)}
          >
            <DeckCard card={leaving.card} />
          </div>
        ) : null}
        <div
          className={cn(
            "fade-in-0 animate-in flex w-full touch-pan-y justify-center select-none",
            enterClass,
            drag
              ? "duration-180"
              : "transition-transform duration-200 motion-reduce:transition-none"
          )}
          key={card.id}
          onClickCapture={(event) => {
            if (dragged.current) {
              event.stopPropagation();
              dragged.current = false;
            }
          }}
          onPointerCancel={() => setDrag(null)}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          style={{
            transform: dragOffset
              ? `translateX(${dragOffset}px) rotate(${dragOffset / 40}deg)`
              : undefined,
          }}
        >
          <button
            aria-label={t("openDetails", { type: typeLabel })}
            className="focus-visible:ring-ring w-full cursor-pointer rounded-2xl text-left focus-visible:ring-2 focus-visible:outline-none"
            onClick={() => onOpenCard(card.id)}
            type="button"
          >
            <div className="flex justify-center">
              <DeckCard card={card} />
            </div>
          </button>
        </div>
        <div className="text-muted-foreground mt-3 flex min-h-6 flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm">
          <span>{typeLabel}</span>
          <span aria-hidden="true">·</span>
          <span>{t("added", { date: savedDate.format(card.createdAt) })}</span>
          {live?.isDeleted ? (
            <span className="bg-muted rounded-full px-2 py-0.5 text-xs">
              {t("inTrash")}
            </span>
          ) : null}
          {!live?.isDeleted && live?.isArchived && (
            <span className="bg-muted rounded-full px-2 py-0.5 text-xs">
              {t("archived")}
            </span>
          )}
          {swipeHint ? (
            <span className="text-foreground font-medium">
              {swipeHint === "archive"
                ? t("releaseToArchive")
                : t("releaseToKeep")}
            </span>
          ) : null}
        </div>
      </div>
    );
  };

  const showActions = deck.status === "ready" && !deck.done && deck.total > 0;
  let statusText: string | null = null;
  if (deck.status === "error") {
    statusText = t("loadFailed");
  } else if (deck.status === "ready" && deck.total === 0) {
    statusText = t("empty");
  } else if (deck.status === "ready" && deck.done) {
    statusText = t("allCaughtUp");
  } else if (showActions && deck.current) {
    statusText = `${t("progress", { position: deck.position, total: deck.total })}. ${getCardAccessibleLabel(deck.current, tCardLabel, tLinkTitle)}`;
  }

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onExit();
        }
      }}
      open={open}
    >
      <DialogContent
        className="fixed top-0 left-0 h-dvh w-dvw max-w-none translate-x-0! translate-y-0! transform-none overscroll-contain rounded-none! border-0 p-0 shadow-none outline-none [--revisit-card-height:min(50dvh,34rem)] sm:max-w-none"
        data-revisit-deck=""
        initialFocus={contentRef}
        onKeyDown={handleKeyDown}
        ref={contentRef}
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{t("title")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("description", { undoKey: UNDO_KEY })}
        </DialogDescription>
        <div className="flex h-dvh w-full flex-col overflow-hidden">
          <EffectView
            component={DeckHeader}
            onEmit={onExit}
            props={{
              title: t("title"),
              close: t("close"),
              progress: showActions
                ? t("progress", { position: deck.position, total: deck.total })
                : null,
              fraction: showActions ? deck.position / deck.total : 0,
            }}
          />
          {/* Only the position is announced, not the whole card and its
              buttons again on every keep or archive. */}
          <div className="sr-only" role="status">
            {statusText}
          </div>
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 overflow-hidden px-4">
            {renderBody()}
            {showActions ? (
              <div className="flex flex-col items-center gap-3">
                <EffectView
                  component={DeckActions}
                  onEmit={act}
                  props={{
                    pending: deck.pending,
                    archive: t("archive"),
                    keep: t("keep"),
                  }}
                />
                <p className="text-muted-foreground text-xs max-sm:hidden">
                  {t.rich("keyHints", { kbd, undoKey: UNDO_KEY })}
                </p>
                <p className="text-muted-foreground text-xs sm:hidden">
                  {t("swipeHint")}
                </p>
              </div>
            ) : null}
          </div>
          <div aria-hidden="true" className="h-20 shrink-0" />
        </div>
      </DialogContent>
    </Dialog>
  );
}
