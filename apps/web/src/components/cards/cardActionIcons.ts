import type { ActionCard, CardActionId } from "../../lib/cardActions";
import type { CardMenuIcon } from "./CardMenuPopup";

export function cardActionIconName(
  action: CardActionId,
  card: ActionCard & { completedAt?: number | null }
): CardMenuIcon {
  switch (action) {
    case "favorite":
      return "Heart";
    case "pin":
      return card.isPinned ? "PinOff" : "Pin";
    case "addTags":
      return "Tag";
    case "archive":
      return card.isArchived ? "ArchiveArrowUp" : "Archive";
    case "moveToTrash":
    case "deleteForever":
      return "Trash";
    case "restore":
      return "RotateCcw";
    case "select":
      return "SquareCheckBig";
    case "done":
      return card.completedAt ? "CircleCheck" : "Circle";
    case "copy":
      return "Copy";
    default:
      return action satisfies never;
  }
}

export const cardActionIconClass = (
  action: CardActionId,
  card: ActionCard
): string | undefined =>
  action === "favorite" && card.isFavorited
    ? "fill-destructive text-destructive"
    : undefined;
