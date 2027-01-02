import { draw } from "@/__tests__/helpers/page";
import { GRID_CARD_ACTIONS } from "@/lib/cardActions";
import { TILE_SIZES } from "../../media/gridTileWidth";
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
      open: false,
      selected: isSelected,
      selecting: isSelectionMode,
      sizes: TILE_SIZES,
      tabStop: isTabStop,
    },
    (event: typeof GridCardEvent.Type) => {
      switch (event._tag) {
        case "Pressed":
          onClick?.(card);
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
