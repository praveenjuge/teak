import { draw } from "@/__tests__/helpers/page";
import { GRID_CARD_ACTIONS } from "@/lib/cardActions";
import { tileSizes } from "../../media/gridTileWidth";
import { GridCard, type GridCardEvent } from "../GridCard";
import type { CardProps } from "../types";

/** `GridCard` as the tests mount it. */
export const Card = ({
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
}: CardProps) =>
  draw(
    GridCard,
    {
      actions: [...actions],
      card,
      draggable: nativeDrag,
      inFolder: Boolean(onRemoveFromFolder),
      isPriority,
      selected: isSelected,
      selecting: isSelectionMode,
      sizes: tileSizes(0),
      tabStop: isTabStop,
    },
    (event: typeof GridCardEvent.Type) => {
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
    }
  );
