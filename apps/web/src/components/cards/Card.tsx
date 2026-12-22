import { memo } from "react";
import { EffectView } from "@/components/ui/EffectView";
import { GRID_CARD_ACTIONS } from "../../lib/cardActions";
import { tileSizes } from "../media/gridTileWidth";
import { GridCard, type GridCardEvent } from "./GridCard";
import type { CardProps } from "./types";

/** `GridCard` for the lists that are still React's. */
export const Card = memo(function Card({
  actions = GRID_CARD_ACTIONS,
  card,
  onAction,
  onClick,
  onEditFolders,
  onEditLink,
  isSelectionMode = false,
  isSelected = false,
  isPriority = false,
  isTabStop = true,
  nativeDrag = true,
  onRemoveFromFolder,
}: CardProps) {
  return (
    <EffectView
      component={GridCard}
      onEmit={(event: typeof GridCardEvent.Type) => {
        switch (event._tag) {
          case "Pressed":
            onClick?.(card, event.from ?? undefined);
            break;
          case "Acted":
            onAction?.(event.action, card);
            break;
          case "EditedFolders":
            onEditFolders?.(card.id);
            break;
          case "EditedLink":
            onEditLink?.(card.id);
            break;
          default:
            onRemoveFromFolder?.(card.id);
        }
      }}
      props={{
        actions: [...actions],
        card,
        draggable: nativeDrag,
        inFolder: Boolean(onRemoveFromFolder),
        isPriority,
        selected: isSelected,
        selecting: isSelectionMode,
        sizes: tileSizes(0),
        tabStop: isTabStop,
      }}
    />
  );
});
