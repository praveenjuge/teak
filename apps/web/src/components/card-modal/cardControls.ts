import { doneActionLabel } from "@teak/shared/cards/linkCategories";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { RotateCcw, Trash } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import {
  type CardActionId,
  cardActionAvailable,
  cardActionKeyName,
  cardActionLabel,
} from "@/lib/cardActions";
import type { ClientCard } from "@/lib/cardTypes";
import type { Translations } from "@/lib/i18n";
import { ActionButton } from "./CardActionButton";

/** What a button or menu item in the card dialog does. */
export const CardControl = Schema.Literals([
  "archive",
  "close",
  "copy",
  "deleteForever",
  "done",
  "download",
  "favorite",
  "folder",
  "moveToTrash",
  "next",
  "open",
  "pdf",
  "pin",
  "previous",
  "refresh",
  "restore",
  "similar",
]);
export type CardControl = typeof CardControl.Type;

/** What can be done with the open card now. */
export const Controls = Schema.Struct({
  canCopy: Schema.Boolean,
  canDownload: Schema.Boolean,
  canFindSimilar: Schema.Boolean,
  downloading: Schema.Boolean,
  mobile: Schema.Boolean,
  /** The PDF a link points to, when Teak can save it. */
  pdf: Schema.NullOr(Schema.Literals(["ready", "saving"])),
  refreshing: Schema.Boolean,
});
export type Controls = typeof Controls.Type;

export const HEADER_ICON_CLASS =
  "fallback:text-muted-foreground fallback:hover:bg-muted hover:text-foreground focus-visible:ring-ring data-popup-open:bg-muted data-popup-open:text-foreground fallback:size-8 fallback:disabled:pointer-events-none fallback:disabled:opacity-35 fallback:[&_svg]:size-4 flex shrink-0 items-center justify-center rounded-full transition-colors focus-visible:ring-2 focus-visible:outline-none";

const PRIMARY_CLASS = {
  compact:
    "panel:ml-1.5 h-8 rounded-full bg-foreground px-3.5 text-background hover:bg-foreground/85",
  full: "h-9 w-full rounded-full bg-foreground text-background hover:bg-foreground/85",
  quiet: "h-8 w-full rounded-full",
};
type Press<M> = (control: CardControl) => M;
interface Shown {
  card: ClientCard;
  controls: Controls;
  i18n: Translations;
}

export const doneLabel = ({ card, i18n }: Omit<Shown, "controls">) => {
  const t = i18n.t("cardModal");
  const verb = doneActionLabel(card.linkCategory);
  return {
    mark: t("done.markAs", { verb }),
    marked: t("done.marked", { verb }),
    unmark: t("done.markAsNot", { verb }),
  };
};

export const actionLabel = (
  action: CardActionId,
  { card, i18n }: Omit<Shown, "controls">
) => {
  const label = cardActionLabel(action, card);
  return label ? i18n.t("cards.menu")(label) : "";
};

/** The card's main button: opens a link, or downloads a file. */
export function primaryButton<M>(
  h: Html.H<M>,
  { card, controls, i18n }: Shown,
  press: Press<M>,
  style: "compact" | "quiet" = "compact"
) {
  const t = i18n.t("cardModal.header");
  if (card.url && !card.isDeleted) {
    return ActionButton(h, {
      key: `primary-${style}`,
      onEmit: () => press("open"),
      props: {
        className: buttonVariants({
          className: PRIMARY_CLASS[style],
          size: "sm",
        }),
        id: "open",
        label: t("openTooltip"),
        shortcut: "O",
        text: t("open"),
      },
    });
  }
  // A file with a URL downloads from the menu, which Trash doesn't have.
  if (controls.canDownload && (!card.url || style === "quiet")) {
    return ActionButton(h, {
      key: `primary-${style}`,
      onEmit: () => press("download"),
      props: {
        busy: controls.downloading,
        className: buttonVariants({
          className: PRIMARY_CLASS[style],
          size: "sm",
          variant: style === "quiet" ? "secondary" : undefined,
        }),
        disabled: controls.downloading,
        id: "download",
        label: t("downloadTooltip"),
        shortcut: "O",
        text: controls.downloading ? t("downloading") : t("download"),
      },
    });
  }
  return null;
}

interface SidebarButton {
  id: "copy" | "done" | "favorite" | "folder";
  label: string;
  pressed?: boolean;
  shortcut?: string;
}

const sidebarButtons = (shown: Shown): SidebarButton[] => {
  const { card, controls, i18n } = shown;
  const t = i18n.t("cardModal");
  const buttons: SidebarButton[] = [
    {
      id: "favorite",
      label: actionLabel("favorite", shown),
      pressed: Boolean(card.isFavorited),
      shortcut: cardActionKeyName("favorite") ?? undefined,
    },
  ];
  if (cardActionAvailable("done", card)) {
    const pressed = Boolean(card.completedAt);
    const { mark, marked } = doneLabel(shown);
    buttons.push({
      id: "done",
      label: pressed ? marked : mark,
      pressed,
      shortcut: cardActionKeyName("done") ?? undefined,
    });
  }
  if (controls.canCopy) {
    buttons.push({
      id: "copy",
      label: actionLabel("copy", shown),
      shortcut: cardActionKeyName("copy") ?? undefined,
    });
  }
  buttons.push({
    id: "folder",
    label: t("menu.addToFolder"),
  });
  return buttons;
};

/** The buttons for what is done most with a card. */
export const sidebarActions = <M>(
  h: Html.H<M>,
  shown: Shown,
  press: Press<M>
) =>
  sidebarButtons(shown).map((button) => {
    const on = button.pressed && button.id === "done";
    return ActionButton(h, {
      key: button.id,
      onEmit: () => press(button.id),
      props: {
        ...button,
        className: `${HEADER_ICON_CLASS}${on ? " text-primary" : ""}`,
      },
    });
  });

export const deleteForeverButton = Html.ref("DeleteForever", "button");

/** What replaces the buttons of a card in Trash. */
export function trashActions<M>(h: Html.H<M>, shown: Shown, press: Press<M>) {
  const t = shown.i18n.t("cardModal.trash");
  const button = h.button.attrs({ "data-slot": "button", type: "button" });
  return h.div.class("flex flex-col gap-2").children(
    h.div.class("space-y-2").children(
      h.p
        .attr("role", "status")
        .class("text-muted-foreground flex items-center gap-1.5 text-sm")
        .children(Icon(h, Trash, { class: "size-3.5" }), t("inTrash")),
      button
        .class(buttonVariants({ className: PRIMARY_CLASS.full, size: "sm" }))
        .on("click", press("restore"))
        .children(Icon(h, RotateCcw), t("restore"))
    ),
    !shown.controls.mobile && primaryButton(h, shown, press, "quiet"),
    button
      .ref(deleteForeverButton)
      .class(
        buttonVariants({
          className:
            "text-destructive hover:bg-destructive/10 hover:text-destructive h-8 w-full rounded-full",
          size: "sm",
          variant: "ghost",
        })
      )
      .on("click", press("deleteForever"))
      .children(Icon(h, Trash), t("deleteForever"))
  );
}

/** The buttons to the cards on either side. */
export const stepButton = <M>(
  h: Html.H<M>,
  { i18n }: Pick<Shown, "i18n">,
  press: Press<M>,
  { direction, enabled }: { direction: "next" | "previous"; enabled: boolean }
) => {
  const t = i18n.t("cardModal.header");
  const previous = direction === "previous";
  return ActionButton(h, {
    key: direction,
    onEmit: () => press(direction),
    props: {
      className: HEADER_ICON_CLASS,
      disabled: !enabled,
      id: direction,
      label: previous ? t("previousCard") : t("nextCard"),
      shortcut: previous ? "←" : "→",
    },
  });
};

export const closeButton = <M>(
  h: Html.H<M>,
  { i18n }: Pick<Shown, "i18n">,
  press: Press<M>
) =>
  ActionButton(h, {
    key: "close",
    onEmit: () => press("close"),
    props: {
      className: HEADER_ICON_CLASS,
      id: "close",
      label: i18n.t("common")("close"),
      shortcut: "Esc",
    },
  });
