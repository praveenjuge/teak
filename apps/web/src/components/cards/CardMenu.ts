import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu, MenuInteraction } from "effect/ui/kit/Menu";
import { Rect } from "effect/ui/kit/Positioning";
import * as UiSchema from "effect/ui/UiSchema";
import {
  Archive,
  ArchiveArrowUp,
  Circle,
  CircleCheck,
  Copy,
  ExternalLink,
  Folder,
  FolderMinus,
  Heart,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  SquareCheckBig,
  Tag,
  Trash,
} from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { runShortcuts } from "@/lib/runMenuShortcuts";

const icons = {
  Archive,
  ArchiveArrowUp,
  Circle,
  CircleCheck,
  Copy,
  ExternalLink,
  Folder,
  FolderMinus,
  Heart,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  SquareCheckBig,
  Tag,
  Trash,
};
export type CardMenuIcon = keyof typeof icons;
const Item = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  icon: Schema.Literals(Object.keys(icons) as CardMenuIcon[]),
  iconClassName: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  destructive: Schema.optional(Schema.Boolean),
  shortcut: Schema.optional(
    Schema.Struct({ keys: Schema.String, label: Schema.String })
  ),
});
const Entry = Schema.Union([Item, Schema.Struct({ separator: Schema.String })]);
export type CardMenuEntry = typeof Entry.Type;

const Message = UiSchema.TaggedEnum({
  Pick: { value: Schema.String },
  Close: { restore: Schema.Boolean },
});
/** A card's actions, from its More button, a right click or a long press. */
export const CardMenu = Html.component({
  name: "GridCardActions",
  props: Schema.Struct({
    id: Schema.String,
    label: Schema.String,
    anchor: Schema.Union([Schema.String, Rect]),
    context: Schema.Boolean,
    method: MenuInteraction,
    entries: Schema.Array(Entry),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
  events: Message,
}).make({
  init: () => ({ open: true }),
  update: {
    Pick: ($, event) => $.emit(event),
    Close: ($, event) => $.evolve({ open: false }).emit(event),
  },
  view: (h, state) => {
    const p = h.props;
    const slot = p.context ? "context-menu" : "dropdown-menu";
    const menu = Menu(h, {
      props: {
        id: p.id,
        items: p.entries.flatMap((entry) =>
          "separator" in entry
            ? []
            : [
                {
                  value: entry.id,
                  label: entry.label,
                  disabled: entry.disabled,
                },
              ]
        ),
        open: state.open,
        anchor: p.anchor,
        openMethod: p.method,
        modal: p.context,
        side: p.context ? "right" : "bottom",
        sideOffset: p.context ? 2 : 4,
        align: p.context ? "start" : "end",
        finalFocus: false,
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: ({ reason }) =>
          Message.Close({
            restore:
              reason === "escape-key" ||
              (p.context && reason === "outside-press"),
          }),
        Picked: ({ value }) => Message.Pick({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
      },
      view: (m) =>
        m.positioner(h.div.class("positioner")).children(
          m
            .popup(
              h.div
                .attrs({
                  "data-slot": `${slot}-content`,
                  "aria-label": p.label,
                })
                .class("menu popup-scroll card-menu")
            )
            .children(
              p.entries.map((entry) => {
                if ("separator" in entry) {
                  return m.separator(
                    h.div.class("menu-separator").key(entry.separator)
                  );
                }
                return m
                  .item({
                    value: entry.id,
                    element: h.div
                      .attrs({
                        "data-slot": `${slot}-item`,
                        "aria-keyshortcuts": entry.shortcut?.keys,
                        "data-variant": entry.destructive
                          ? "destructive"
                          : "default",
                      })
                      .class(
                        "menu-item menu-item-md",
                        entry.destructive ? "menu-item-danger" : "highlightable"
                      ),
                  })
                  .children(
                    Icon(h, icons[entry.icon], {
                      class:
                        entry.iconClassName ??
                        (entry.destructive ? "danger" : "muted"),
                    }),
                    entry.label,
                    entry.shortcut &&
                      h.span
                        .attr("aria-hidden", "true")
                        .class("menu-shortcut-fine")
                        .children(entry.shortcut.label)
                  );
              })
            )
        ),
    });
    return h.div.class("no-box").onMount(runShortcuts()).children(menu);
  },
});
