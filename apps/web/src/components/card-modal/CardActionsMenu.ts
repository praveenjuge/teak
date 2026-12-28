import "./open-card.css";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import {
  Archive,
  ArchiveArrowUp,
  Circle,
  CircleCheck,
  Copy,
  Download,
  Ellipsis,
  FileDown,
  FolderPlus,
  Heart,
  type IconNode,
  LoaderCircle,
  Pin,
  PinOff,
  RefreshCw,
  Sparkles,
  Trash,
} from "vadivam";
import { Icon } from "@/components/ui/Icon";
import {
  type CardActionId,
  cardActionAvailable,
  cardActionShortcut,
} from "@/lib/cardActions";
import { OpenedCard } from "@/lib/cardSchema";
import type { ClientCard } from "@/lib/cardTypes";
import { I18n, type Translations } from "@/lib/i18n";
import { runShortcuts } from "@/lib/runMenuShortcuts";
import {
  actionLabel,
  CardControl,
  Controls,
  doneLabel,
  HEADER_ICON_CLASS,
} from "./cardControls";

interface Item {
  busy?: boolean;
  disabled?: boolean;
  icon: IconNode;
  keyLabel?: string;
  keys?: string;
  label: string;
  value: CardControl;
}

const shortcutOf = (action: CardActionId) => {
  const shortcut = cardActionShortcut(action);
  return shortcut ? { keyLabel: shortcut.label, keys: shortcut.keys } : {};
};

/** On a phone the menu also holds what the sidebar's buttons do. */
function phoneItems(card: ClientCard, i18n: Translations): Item[] {
  const items: Item[] = [
    {
      icon: Heart,
      keys: shortcutOf("favorite").keys,
      label: actionLabel("favorite", { card, i18n }),
      value: "favorite",
    },
  ];
  if (cardActionAvailable("done", card)) {
    const { mark, unmark } = doneLabel({ card, i18n });
    items.push({
      icon: card.completedAt ? CircleCheck : Circle,
      keys: shortcutOf("done").keys,
      label: card.completedAt ? unmark : mark,
      value: "done",
    });
  }
  items.push({
    icon: FolderPlus,
    label: i18n.t("cardModal.menu")("addToFolder"),
    value: "folder",
  });
  return items;
}

const libraryItems = (card: ClientCard, i18n: Translations): Item[] =>
  (
    [
      ["pin", card.isPinned ? PinOff : Pin],
      ["archive", card.isArchived ? ArchiveArrowUp : Archive],
      ["moveToTrash", Trash],
    ] as const
  )
    .filter(([action]) => cardActionAvailable(action, card))
    .map(([value, icon]) => ({
      ...shortcutOf(value),
      icon,
      label: actionLabel(value, { card, i18n }),
      value,
    }));

function detailItems(
  { canFindSimilar, refreshing }: Controls,
  i18n: Translations
): Item[] {
  const t = i18n.t("cardModal.menu");
  const refresh: Item = {
    busy: refreshing,
    disabled: refreshing,
    icon: RefreshCw,
    label: t("refreshDetails"),
    value: "refresh",
  };
  return canFindSimilar
    ? [{ icon: Sparkles, label: t("moreLikeThis"), value: "similar" }, refresh]
    : [refresh];
}

function downloadItems(
  card: ClientCard,
  { canDownload, downloading, pdf }: Controls,
  i18n: Translations
): Item[] {
  const t = i18n.t("cardModal.menu");
  const items: Item[] = [];
  if (canDownload && card.url) {
    items.push({
      disabled: downloading,
      icon: Download,
      label: t("download"),
      value: "download",
    });
  }
  if (pdf && !card.isDeleted) {
    const saving = pdf === "saving";
    items.push({
      busy: saving,
      disabled: saving,
      icon: FileDown,
      label: saving ? t("savingPdf") : t("savePdf"),
      value: "pdf",
    });
  }
  return items;
}

/** The menu's items, in groups that a line parts. */
const menuGroups = (
  card: ClientCard,
  controls: Controls,
  i18n: Translations
): Item[][] => {
  const { isDeleted } = card;
  const copy: Item = {
    icon: Copy,
    keys: shortcutOf("copy").keys,
    label: actionLabel("copy", { card, i18n }),
    value: "copy",
  };
  return [
    controls.mobile && !isDeleted ? phoneItems(card, i18n) : [],
    controls.mobile && controls.canCopy ? [copy] : [],
    downloadItems(card, controls, i18n),
    isDeleted ? [] : detailItems(controls, i18n),
    isDeleted ? [] : libraryItems(card, i18n),
  ].filter((group) => group.length > 0);
};

const Pressed = Schema.TaggedStruct("Pressed", { control: CardControl });
const Message = UiSchema.TaggedEnum({
  Picked: { value: CardControl },
  Settled: { open: Schema.Boolean },
  Toggled: { open: Schema.Boolean },
  ToggledTip: { open: Schema.Boolean },
});

/** Everything else the open card can do, behind its More button. */
export const CardActionsMenu = Html.component({
  name: "CardActionsMenu",
  props: Schema.Struct({
    card: OpenedCard,
    controls: Controls,
  }),
  model: Schema.Struct({
    /** The folder dialog waits for the menu to give the focus back. */
    folder: Schema.Boolean,
    open: Schema.Boolean,
    tip: Schema.Boolean,
  }),
  message: Message,
  events: Pressed,
  reads: { i18n: I18n },
}).make({
  init: () => ({ folder: false, open: false, tip: false }),
  update: {
    Picked: ($, { value }) =>
      value === "folder"
        ? $.evolve({ folder: true })
        : $.emit(Pressed.make({ control: value })),
    Settled: ($, { open }) =>
      $.model.folder && !open
        ? $.evolve({ folder: false }).emit(Pressed.make({ control: "folder" }))
        : $.model,
    Toggled: ($, { open }) => $.evolve({ open }),
    ToggledTip: ($, { open }) => $.evolve({ tip: open }),
  },
  view: (h, { open, tip: showTip }) => {
    const { card, controls } = h.props;
    const { i18n } = h.reads;
    const t = i18n.t("cardModal.menu");
    const groups = menuGroups(card, controls, i18n);
    const items = groups.flat();
    if (!items.length) {
      return h.div.class("no-box").children();
    }
    const label = t("moreActions");
    // "Press <kbd>?</kbd> for all shortcuts", in pieces: every second one is
    // a key.
    const hint = controls.mobile
      ? []
      : t
          .markup("shortcutsHint", { kbd: (key) => `<kbd>${key}</kbd>` })
          .split(/<\/?kbd>/);
    const menu = Menu(h, {
      props: {
        open,
        items: items.map(({ value, label, disabled }) => ({
          value,
          label,
          disabled,
        })),
        modal: false,
        align: "end",
        sideOffset: 4,
      },
      onEmit: {
        RequestedOpen: () => Message.Toggled({ open: true }),
        RequestedClose: () => Message.Toggled({ open: false }),
        Picked: ({ value }) => {
          const item = items.find((option) => option.value === value);
          return item && Message.Picked({ value: item.value });
        },
        Settled: ({ open: isOpen }) => Message.Settled({ open: isOpen }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
      },
      view: (m) => {
        const trigger = Tooltip(h, {
          props: {
            open: showTip && !open,
            delay: 300,
            side: "bottom",
            describesTrigger: true,
          },
          onEmit: {
            RequestedOpen: () => Message.ToggledTip({ open: true }),
            RequestedClose: () => Message.ToggledTip({ open: false }),
          },
          view: (tip) =>
            h.div.class("no-box").children(
              m
                .trigger({
                  element: tip.trigger(
                    h.button
                      .attrs({
                        // The tooltip redraws this button on its own. Without
                        // a fixed id the menu numbers it again and loses it.
                        id: h.id("more"),
                        type: "button",
                        "aria-label": label,
                        "data-slot": "dropdown-menu-trigger",
                      })
                      .class(
                        HEADER_ICON_CLASS,
                        open && "card-actions-trigger-open"
                      )
                  ),
                })
                .children(Icon(h, Ellipsis)),
              tip
                .positioner(h.div.class("positioner"))
                .children(
                  tip
                    .popup(
                      h.div
                        .attr("data-slot", "tooltip-content")
                        .class("card-actions-tip")
                    )
                    .children(
                      label,
                      tip.arrow(h.div.class("tooltip-arrow-vertical"))
                    )
                )
            ),
        });
        const row = (item: Item) =>
          m
            .item({
              value: item.value,
              element: h.div
                .attrs({
                  "data-slot": "dropdown-menu-item",
                  "aria-keyshortcuts": item.keys,
                  "aria-busy": item.busy ? "true" : undefined,
                })
                .class(
                  "menu-item menu-item-md",
                  item.value === "moveToTrash"
                    ? "menu-item-danger"
                    : "highlightable menu-item-plain"
                ),
            })
            .children(
              Icon(h, item.busy ? LoaderCircle : item.icon, {
                class: item.busy ? "spin" : undefined,
              }),
              item.label,
              item.keyLabel &&
                h.span
                  .attr("aria-hidden", "true")
                  .class("menu-shortcut")
                  .children(item.keyLabel)
            );
        const rows = groups.flatMap((group, index) => [
          index > 0 && m.separator(h.div.class("menu-separator")),
          ...group.map(row),
        ]);
        const popup = m
          .popup(
            h.div
              .attr("data-slot", "dropdown-menu-content")
              .class("menu card-actions-menu")
          )
          .children(
            rows,
            hint.length > 0 &&
              h.div
                .class("card-actions-facts")
                .children(
                  hint.map((part, i) =>
                    i % 2
                      ? h.kbd.class("card-actions-key").children(part)
                      : part
                  )
                )
          );
        return h.div
          .class("no-box")
          .children(
            trigger,
            m.positioner(h.div.class("positioner")).children(popup)
          );
      },
    });
    return h.div.class("no-box").onMount(runShortcuts()).children(menu);
  },
});
