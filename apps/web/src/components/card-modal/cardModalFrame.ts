import { Schema } from "effect";
import { cn } from "../../lib/utils";

/** How an open card is laid out: in a side panel, or in a phone's sheet. */
export const CardLayout = Schema.Literals(["panel", "sheet"]);
export type CardLayout = typeof CardLayout.Type;

const FRAME_CLASS = {
  panel: "card-panel-frame",
  sheet: "card-sheet-frame",
} as const satisfies Record<CardLayout, string>;

/** Where a card opens. */
export const cardModalFrameClass = (layout: CardLayout): string =>
  FRAME_CLASS[layout];

export const cardSurfaceClass = (layout: CardLayout): string =>
  cn(
    "card-surface",
    layout === "panel" ? "card-surface-panel" : "card-surface-sheet"
  );

/** The card and its details scroll as one column. */
export const CARD_SCROLLER_CLASS = "card-scroller";

export const CARD_MODAL_OVERLAY_CLASS = "card-overlay";
