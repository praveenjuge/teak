import { cn } from "../../lib/utils";

/** A pinned card's slot in the strip, sortable or not. */
export const stripItemClass = (dragging: boolean) =>
  cn(
    "relative w-48 shrink-0 cursor-grab touch-pan-x snap-start sm:w-56",
    "[--card-tile-height:10.5rem] [&_[data-card-footer]]:hidden",
    dragging && "z-30 cursor-grabbing opacity-80"
  );
