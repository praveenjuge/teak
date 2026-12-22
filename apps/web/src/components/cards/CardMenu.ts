import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu, MenuInteraction } from "effect/ui/kit/Menu";
import { Rect } from "effect/ui/kit/Positioning";
import * as Mount from "effect/ui/Mount";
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
import { runMenuItemShortcut } from "@/lib/menuShortcuts";
import { listen } from "@/lib/scoped";

/**
 * Runs the item whose shortcut is pressed. It listens on the document, since
 * type-to-find hears keys at the view's root before the menu itself does.
 */
const runShortcuts = Mount.make(
  "RunMenuShortcuts",
  {},
  (element: HTMLDivElement) =>
    Effect.andThen(
      listen<Document, KeyboardEvent>(
        element.ownerDocument,
        "keydown",
        (event) => {
          if (event.target instanceof Node && element.contains(event.target)) {
            runMenuItemShortcut(event, element);
          }
        },
        { capture: true }
      ),
      Effect.never
    )
);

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
        m
          .positioner(
            h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")
          )
          .children(
            m
              .popup(
                h.div
                  .attrs({
                    "data-slot": `${slot}-content`,
                    "aria-label": p.label,
                  })
                  .class(
                    "bg-popover text-popover-foreground max-h-(--available-height) w-48 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl border p-1 shadow-md outline-none"
                  )
              )
              .children(
                p.entries.map((entry) => {
                  if ("separator" in entry) {
                    return m.separator(
                      h.div
                        .class("bg-border -mx-1 my-1 h-px")
                        .key(entry.separator)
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
                          "relative flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-hidden data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
                          entry.destructive
                            ? "text-destructive data-highlighted:bg-destructive/10 dark:data-highlighted:bg-destructive/20"
                            : "data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                        ),
                    })
                    .children(
                      Icon(h, icons[entry.icon], {
                        class:
                          entry.iconClassName ??
                          (entry.destructive
                            ? "text-destructive"
                            : "text-muted-foreground"),
                      }),
                      entry.label,
                      entry.shortcut &&
                        h.span
                          .attr("aria-hidden", "true")
                          .class(
                            "text-muted-foreground ml-auto text-xs tracking-widest pointer-coarse:hidden"
                          )
                          .children(entry.shortcut.label)
                    );
                })
              )
          ),
    });
    return h.div.class("contents").onMount(runShortcuts()).children(menu);
  },
});
