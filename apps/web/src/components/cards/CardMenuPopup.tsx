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
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { runMenuItemShortcut } from "@/lib/menuShortcuts";
import type { CardMenuEntry, CardMenuOpening } from "./CardMenu";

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
const Message = UiSchema.TaggedEnum({
  Pick: { value: Schema.String },
  Close: { restore: Schema.Boolean },
});
const Actions = Html.component({
  name: "GridCardActions",
  props: Schema.Struct({
    id: Schema.String,
    label: Schema.String,
    anchor: Schema.Union([Schema.String, Rect]),
    context: Schema.Boolean,
    method: MenuInteraction,
    entries: Schema.Array(
      Schema.Union([Item, Schema.Struct({ separator: Schema.String })])
    ),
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
    return Menu(h, {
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
  },
});

export function CardMenuPopup({
  entries,
  opening,
  id,
  label,
  onClose,
}: {
  entries: CardMenuEntry[];
  opening: CardMenuOpening;
  id: string;
  label: string;
  onClose: (restore: boolean) => void;
}) {
  const { anchor, context, method } = opening;
  return (
    <div className="contents" onKeyDownCapture={runMenuItemShortcut}>
      <EffectView
        component={Actions}
        onEmit={(event) => {
          if (event._tag === "Close") {
            onClose(event.restore);
            return;
          }
          const entry = entries.find(
            (row) => "id" in row && row.id === event.value
          );
          if (entry && "id" in entry && !entry.disabled) {
            entry.onSelect();
          }
        }}
        props={{
          id,
          label,
          context,
          method,
          anchor:
            typeof anchor === "string"
              ? anchor
              : { ...anchor, width: 0, height: 0 },
          entries: entries.map((entry) => {
            if ("separator" in entry) {
              return entry;
            }
            const { onSelect: _, ...item } = entry;
            return item;
          }),
        }}
      />
    </div>
  );
}
