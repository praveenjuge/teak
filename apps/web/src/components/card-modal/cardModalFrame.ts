import { Schema } from "effect";
import { cardDialogStage } from "../../lib/cardTypes";
import { cn } from "../../lib/utils";

/**
 * How an open card is laid out: in a panel beside the library, in the dialog
 * over it, or in a phone's sheet. A Revisit deck fills the window, so a card
 * opened from it takes the dialog.
 */
export const CardLayout = Schema.Literals(["modal", "panel", "sheet"]);
export type CardLayout = typeof CardLayout.Type;

export const cardLayout = ({
  full,
  phone,
}: {
  full: boolean;
  phone: boolean;
}): CardLayout => {
  if (phone) {
    return "sheet";
  }
  return full ? "modal" : "panel";
};

type Stage = "media" | "reading" | "note" | "compact";

export const SHORT_NOTE_MAX_CHARS = 280;
const SHORT_NOTE_MAX_LINES = 6;

interface FramedCard {
  content?: string;
  type?: string;
}

export function isShortNote(card?: FramedCard | null): boolean {
  if (card?.type !== "text") {
    return false;
  }
  const content = card.content?.trim() ?? "";
  return (
    content.length <= SHORT_NOTE_MAX_CHARS &&
    content.split("\n").length <= SHORT_NOTE_MAX_LINES
  );
}

function stageFor(card?: FramedCard | null, shortNote?: boolean): Stage {
  const stage = cardDialogStage(card?.type);
  if (stage === "text") {
    return (shortNote ?? isShortNote(card)) ? "note" : "reading";
  }
  return stage;
}

const PANEL_CLASS =
  "fixed inset-y-0 right-0 flex w-(--teak-card-panel-width) flex-col outline-none data-open:animate-in data-open:fade-in data-open:duration-150";

/**
 * Where a card opens, and its dialog's size for it. `shortNote` holds a note's size while it's
 * being edited, so the dialog doesn't resize under the cursor.
 */
export function cardModalFrameClass(
  layout: CardLayout,
  card?: FramedCard | null,
  shortNote?: boolean
): string {
  if (layout === "panel") {
    return PANEL_CLASS;
  }
  const stage = stageFor(card, shortNote);
  return cn(
    "fixed top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col outline-none",
    // Opens with an animation and closes at once.
    "data-open:animate-in data-open:fade-in data-open:zoom-in-95 data-open:duration-150",
    "max-md:data-open:slide-in-from-bottom max-md:data-open:zoom-in-100 max-md:top-auto max-md:bottom-0 max-md:left-0 max-md:h-[94dvh] max-md:w-full max-md:translate-x-0 max-md:translate-y-0",
    stage === "media" &&
      "md:h-[min(56rem,calc(100dvh-4rem))] md:w-[min(82rem,calc(100vw-8rem))]",
    stage === "reading" &&
      "md:h-[min(52rem,calc(100dvh-4rem))] md:w-[min(72rem,calc(100vw-8rem))]",
    stage === "note" &&
      "md:h-[min(30rem,calc(100dvh-4rem))] md:w-[min(56rem,calc(100vw-8rem))]",
    stage === "compact" &&
      "md:h-[min(40rem,calc(100dvh-4rem))] md:w-[min(64rem,calc(100vw-8rem))]"
  );
}

const WIDEST_HALF_WIDTH = "min(41rem, 50vw - 4rem)";
const TALLEST_HALF_HEIGHT = "min(28rem, 50dvh - 2rem)";

export function gutterNavStyle(side: "left" | "right"): string {
  return `${side}:calc(50% - ${WIDEST_HALF_WIDTH} - 3.5rem)`;
}

export const GUTTER_CLOSE_STYLE = `right:calc(50% - ${WIDEST_HALF_WIDTH} - 3.375rem);top:calc(50% - ${TALLEST_HALF_HEIGHT})`;

export const cardSurfaceClass = (layout: CardLayout): string =>
  cn(
    "bg-background relative flex min-h-0 w-full flex-1 flex-col overflow-hidden",
    layout === "panel"
      ? "border-l max-[72rem]:shadow-2xl"
      : "rounded-2xl border shadow-2xl max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0"
  );

/** Beside the card in the dialog; otherwise the card scrolls as one column. */
export const CARD_SCROLLER_CLASS =
  "modal:flex-row modal:overflow-y-visible flex min-h-0 flex-1 flex-col overflow-y-auto";

export const CARD_MODAL_OVERLAY_CLASS =
  "data-open:animate-in data-open:fade-in data-open:duration-150 fixed inset-0 bg-black/50 dark:bg-black/80";

export function openOriginStyle(
  origin: { x: number; y: number } | undefined,
  viewport: { height: number; width: number }
): string | undefined {
  if (!origin || viewport.width <= 0 || viewport.height <= 0) {
    return;
  }
  const clamp = (value: number) => Math.min(100, Math.max(0, value));
  const x = clamp((origin.x / viewport.width) * 100);
  const y = clamp((origin.y / viewport.height) * 100);
  return `${x.toFixed(1)}% ${y.toFixed(1)}%`;
}
