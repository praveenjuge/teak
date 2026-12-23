import { Schema } from "effect";
import { cn } from "../../lib/utils";

/** How an open card is laid out: in a side panel, or in a phone's sheet. */
export const CardLayout = Schema.Literals(["panel", "sheet"]);
export type CardLayout = typeof CardLayout.Type;

const FRAME_CLASS = {
  panel:
    "fixed inset-y-0 right-0 flex w-(--teak-card-panel-width) flex-col outline-none data-open:animate-in data-open:fade-in data-open:duration-150",
  sheet:
    "data-open:animate-in data-open:fade-in data-open:slide-in-from-bottom data-open:duration-150 fixed bottom-0 left-0 flex h-[94dvh] w-full flex-col outline-none",
} as const satisfies Record<CardLayout, string>;

/** Where a card opens. */
export const cardModalFrameClass = (layout: CardLayout): string =>
  FRAME_CLASS[layout];

export const cardSurfaceClass = (layout: CardLayout): string =>
  cn(
    "bg-background relative flex min-h-0 w-full flex-1 flex-col overflow-hidden",
    layout === "panel"
      ? "border-l max-[72rem]:shadow-2xl"
      : "rounded-t-2xl border-t shadow-2xl"
  );

/** The card and its details scroll as one column. */
export const CARD_SCROLLER_CLASS =
  "flex min-h-0 flex-1 flex-col overflow-y-auto";

export const CARD_MODAL_OVERLAY_CLASS =
  "data-open:animate-in data-open:fade-in data-open:duration-150 fixed inset-0 bg-black/50 dark:bg-black/80";
