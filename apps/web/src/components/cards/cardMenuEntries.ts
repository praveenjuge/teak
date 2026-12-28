import type { TeakTranslator } from "@teak/shared/i18n";
import {
  actsWhileSelecting,
  type CardActionId,
  cardActionAvailable,
  cardActionLabel,
  cardActionShortcut,
  copyCardShortcut,
} from "@/lib/cardActions";
import type { CardMenuEntry } from "./CardMenu";
import { cardActionIconClass, cardActionIconName } from "./cardActionIcons";
import type { CardWithUrls } from "./types";

/** What a card's menu picks: a card action, or one only the menu has. */
export type CardMenuPick =
  | CardActionId
  | "openLink"
  | "folders"
  | "removeFromFolder"
  | "editLink"
  | "refreshDetails";

export interface CardMenuInput {
  readonly actions: readonly CardActionId[];
  readonly apple: boolean;
  readonly card: CardWithUrls;
  readonly inFolder: boolean;
  readonly refreshing: boolean;
  readonly selected: boolean;
  readonly selecting: boolean;
  readonly t: TeakTranslator<"cards">;
}

/** The menu's rows, for the card as it is and what its list lets it do. */
export const cardMenuEntries = ({
  actions,
  apple,
  card,
  inFolder,
  refreshing,
  selected,
  selecting,
  t,
}: CardMenuInput): CardMenuEntry[] => {
  const row = (
    id: CardMenuPick,
    entry: Omit<Extract<CardMenuEntry, { id: string }>, "id">
  ): CardMenuEntry => ({ id, ...entry });
  const action = (id: CardActionId): CardMenuEntry[] => {
    if (!(actions.includes(id) && cardActionAvailable(id, card))) {
      return [];
    }
    const label =
      id === "select" && selecting && selected
        ? "deselect"
        : cardActionLabel(id, card);
    const shortcut = () =>
      selecting && !actsWhileSelecting(id)
        ? undefined
        : cardActionShortcut(id, apple);
    return [
      row(id, {
        destructive: id === "deleteForever",
        icon: cardActionIconName(id, card),
        iconClassName: cardActionIconClass(id, card),
        label: label ? t(`menu.${label}`) : "",
        shortcut: id === "copy" ? copyCardShortcut(apple) : shortcut(),
      }),
    ];
  };
  const apart = (separator: string, entries: CardMenuEntry[]) =>
    entries.length > 0 ? [{ separator }, ...entries] : [];

  if (card.isDeleted) {
    return [
      ...action("copy"),
      ...action("select"),
      ...action("restore"),
      ...apart("before-delete-forever", action("deleteForever")),
    ];
  }
  return [
    ...(card.url
      ? [row("openLink", { icon: "ExternalLink", label: t("menu.openLink") })]
      : []),
    ...action("copy"),
    ...action("select"),
    ...action("addTags"),
    row("folders", { icon: "Folder", label: t("menu.folders") }),
    ...(inFolder
      ? [
          row("removeFromFolder", {
            icon: "FolderMinus",
            label: t("menu.removeFromFolder"),
          }),
        ]
      : []),
    ...action("favorite"),
    ...action("pin"),
    ...(card.type === "link" && card.url
      ? [row("editLink", { icon: "Pencil", label: t("menu.editLink") })]
      : []),
    row("refreshDetails", {
      disabled: refreshing,
      icon: "RefreshCw",
      label: t("menu.refreshDetails"),
    }),
    ...action("archive"),
    ...apart("before-delete", action("moveToTrash")),
  ];
};
