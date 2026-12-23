import { BULK_CARD_ACTIONS } from "@teak/shared/bulkCardActions";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import {
  Archive,
  ArchiveArrowUp,
  Ellipsis,
  FolderInput,
  FolderMinus,
  FolderPlus,
  Heart,
  HeartOff,
  Link as LinkIcon,
  RotateCcw,
  Tag,
  Tags,
  Trash,
  X,
} from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { type SelectionAction, selectionShortcut } from "../../lib/cardActions";
import { I18n, type Translations } from "../../lib/i18n";
import { runShortcuts } from "../../lib/runMenuShortcuts";

/** The folder the page shows, or the one cards are being added to. */
export const BarFolder = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
});

const PRIMARY = {
  library: "archive",
  archive: "unarchive",
  trash: "restore",
} as const;
const menuActions = [
  "favorite",
  "unfavorite",
  "addTags",
  "removeTags",
  "copyLinks",
  "addToFolder",
  "moveToFolder",
  "removeFromFolder",
  "delete",
] as const;
const icons = {
  archive: Archive,
  unarchive: ArchiveArrowUp,
  restore: RotateCcw,
  favorite: Heart,
  unfavorite: HeartOff,
  addTags: Tag,
  removeTags: Tags,
  copyLinks: LinkIcon,
  addToFolder: FolderPlus,
  moveToFolder: FolderInput,
  removeFromFolder: FolderMinus,
  delete: Trash,
  deleteForever: Trash,
  cancel: X,
};
const SelectionActions = Schema.Literals([
  ...BULK_CARD_ACTIONS,
  "deleteForever",
  "copyLinks",
]);
const Action = Schema.Union([SelectionActions, Schema.Literal("cancel")]);
const Item = Schema.Struct({
  value: Action,
  label: Schema.String,
  shortcut: Schema.optional(
    Schema.Struct({ keys: Schema.String, label: Schema.String })
  ),
});
const Props = Schema.Struct({
  /** The bar only adds the picked cards to this folder. */
  addToFolder: Schema.NullOr(BarFolder),
  allFavorited: Schema.Boolean,
  busy: Schema.Boolean,
  count: Schema.Number,
  folder: Schema.NullOr(BarFolder),
  view: Schema.Literals(["archive", "library", "trash"]),
});
const Event = UiSchema.TaggedEnum({
  Acted: { action: SelectionActions },
  Cancelled: {},
});
const Message = UiSchema.TaggedEnum({
  Toggle: { open: Schema.Boolean },
  Tip: { open: Schema.Boolean, value: Action },
  Run: { value: Action },
});
const Model = Schema.Struct({
  open: Schema.Boolean,
  tip: Schema.NullOr(Action),
});
type H = Html.H<typeof Message.Type>;
type State = typeof Model.Type;

const isDisabled = ({ busy, count }: typeof Props.Type) => count === 0 || busy;

function contents(p: typeof Props.Type, { t: words }: Translations) {
  const { addToFolder, allFavorited, count, folder, view } = p;
  const t = words("selection.bar");
  const context = { allSelectedFavorited: allFavorited, view };
  const item = (value: SelectionAction, label: string) => ({
    value,
    label,
    shortcut: selectionShortcut(value, context),
  });
  const items: (typeof Item.Type)[] = [];
  if (!addToFolder && view !== "trash") {
    for (const action of menuActions) {
      if (action === "removeFromFolder") {
        if (folder) {
          items.push(
            item(action, t("removeFromFolder", { folder: folder.name }))
          );
        }
      } else {
        items.push(
          item(action, t(action === "delete" ? "moveToTrash" : action))
        );
      }
    }
  }
  return {
    disabled: isDisabled(p),
    count:
      addToFolder && count === 0
        ? t("chooseCards")
        : t("selectedCount", { count }),
    primary: addToFolder
      ? {
          value: "addToFolder" as const,
          label: t("addToNamedFolder", { folder: addToFolder.name }),
        }
      : item(PRIMARY[view], t(PRIMARY[view])),
    remove:
      view === "trash" && !addToFolder
        ? item("deleteForever", t("deleteForever"))
        : undefined,
    cancel: {
      value: "cancel" as const,
      label: t("cancelSelection"),
      shortcut: { label: "Esc", keys: "Escape" },
    },
    items,
    more: words("common")("more"),
    moreLabel: t("moreActions"),
  };
}
type Contents = ReturnType<typeof contents>;

function control(
  h: H,
  state: State,
  item: typeof Item.Type,
  disabled: boolean
) {
  const { value, label, shortcut } = item;
  const cancel = value === "cancel";
  const remove = value === "deleteForever";
  const named = value === "addToFolder";
  const style = buttonVariants({
    size: "sm",
    variant: named ? "default" : "secondary",
    className: "max-w-[55%]",
  });
  const button = h.button
    .attrs({
      type: "button",
      "data-slot": "button",
      "aria-keyshortcuts": shortcut?.keys,
      "aria-label": cancel ? label : undefined,
      title: shortcut ? undefined : label,
    })
    .disabled(!cancel && disabled)
    .class(
      cancel &&
        buttonVariants({ size: "icon", variant: "ghost", className: "size-8" }),
      remove &&
        buttonVariants({
          size: "sm",
          variant: "outline",
          className: "text-destructive hover:text-destructive",
        }),
      !(cancel || remove) && style
    )
    .on("click", Message.Run({ value }));
  const children = [
    Icon(h, icons[value]),
    !cancel &&
      h.span.class(remove ? "max-sm:sr-only" : "truncate").children(label),
  ];
  if (!shortcut) {
    return button.children(children);
  }
  return Tooltip(h, {
    key: value,
    props: {
      open: state.tip === value && !state.open,
      side: "bottom",
      delay: 300,
      describesTrigger: true,
    },
    onEmit: {
      RequestedOpen: () => Message.Tip({ value, open: true }),
      RequestedClose: () => Message.Tip({ value, open: false }),
    },
    view: (tip) =>
      h.div
        .class("contents")
        .children(
          tip.trigger(button).children(children),
          tip
            .positioner(
              h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")
            )
            .children(
              tip
                .popup(
                  h.div
                    .attr("data-slot", "tooltip-content")
                    .class(
                      "bg-foreground text-background flex w-fit items-center gap-2 rounded-md px-3 py-1.5 text-xs text-balance"
                    )
                )
                .children(
                  label,
                  h.kbd
                    .attrs({ "aria-hidden": "true", "data-slot": "kbd" })
                    .class(
                      "bg-muted text-muted-foreground pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center rounded-sm border px-1 font-sans text-[11px] leading-none font-medium select-none"
                    )
                    .children(shortcut.label),
                  tip.arrow(
                    h.div.class(
                      "bg-foreground z-50 size-2.5 rotate-45 rounded-[2px] data-[side=bottom]:-top-1 data-[side=top]:-bottom-1"
                    )
                  )
                )
            )
        ),
  });
}
function moreMenu(h: H, state: State, p: Contents) {
  return Menu(h, {
    props: {
      open: state.open,
      items: p.items.map(({ value, label }) => ({ value, label })),
      disabled: p.disabled,
      align: "end",
      sideOffset: 4,
    },
    onEmit: {
      RequestedOpen: () => Message.Toggle({ open: true }),
      RequestedClose: () => Message.Toggle({ open: false }),
      Picked: ({ value }) => {
        const picked = p.items.find((item) => item.value === value);
        return picked && Message.Run({ value: picked.value });
      },
      Settled: () => undefined,
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
    },
    view: (m) => {
      const trigger = m
        .trigger({
          element: h.button
            .attrs({
              type: "button",
              "aria-label": p.moreLabel,
              "data-slot": "button",
            })
            .class(buttonVariants({ size: "sm", variant: "outline" }))
            .disabled(p.disabled),
        })
        .children(
          Icon(h, Ellipsis),
          h.span.class("max-sm:sr-only").children(p.more)
        );
      const rows = p.items.flatMap(({ value, label, shortcut }) => [
        (value === "addTags" ||
          value === "addToFolder" ||
          value === "delete") &&
          m.separator(h.div.class("bg-border -mx-1 my-1 h-px")),
        m
          .item({
            value,
            element: h.div
              .attrs({
                "data-slot": "dropdown-menu-item",
                "aria-keyshortcuts": shortcut?.keys,
              })
              .class(
                "relative flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-hidden data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
                value === "delete"
                  ? "text-destructive data-highlighted:bg-destructive/10 dark:data-highlighted:bg-destructive/20"
                  : "data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg]:text-muted-foreground"
              ),
          })
          .children(
            Icon(h, icons[value]),
            h.span.class("truncate").children(label),
            shortcut &&
              h.span
                .attr("aria-hidden", "true")
                .class("text-muted-foreground ml-auto text-xs tracking-widest")
                .children(shortcut.label)
          ),
      ]);
      const popup = m
        .popup(
          h.div
            .attr("data-slot", "dropdown-menu-content")
            .class(
              "bg-popover text-popover-foreground max-h-(--available-height) w-52 overflow-y-auto rounded-xl border p-1 shadow-md outline-none"
            )
        )
        .children(rows);
      return h.div
        .class("contents")
        .children(
          trigger,
          m
            .positioner(
              h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")
            )
            .children(
              h.div.class("contents").onMount(runShortcuts()).children(popup)
            )
        );
    },
  });
}
/** What can be done to the picked cards, across the top of the page. */
export const BulkActionBar = Html.component({
  name: "BulkActionBar",
  props: Props,
  message: Message,
  events: Event,
  model: Model,
  reads: { i18n: I18n },
}).make({
  init: () => ({ open: false, tip: null }),
  update: {
    Toggle: (_, { open }) => ({ open, tip: null }),
    Tip: ($, { open, value }) => {
      if (open) {
        return $.evolve({ tip: value });
      }
      return $.model.tip === value ? $.evolve({ tip: null }) : $.model;
    },
    Run: ($, { value }) => {
      const closed = $.set({ open: false, tip: null });
      if (value === "cancel") {
        return closed.emit(Event.Cancelled());
      }
      return isDisabled($.props)
        ? closed
        : closed.emit(Event.Acted({ action: value }));
    },
  },
  view: (h, state) => {
    const p = contents(h.props, h.reads.i18n);
    return h.div
      .class(
        "fade-in animate-in bg-background fixed top-0 right-(--teak-content-right) left-(--teak-content-left) z-50 border-b pt-[env(safe-area-inset-top)] transition-[left] duration-150 ease-out"
      )
      .children(
        h.div
          .class("mx-auto flex h-13 max-w-7xl items-center gap-2 px-4")
          .children(
            h.span
              .attr("aria-live", "polite")
              .class("mr-auto truncate text-sm font-medium tabular-nums")
              .children(p.count),
            control(h, state, p.primary, p.disabled),
            p.remove && control(h, state, p.remove, p.disabled),
            p.items.length > 0 && moreMenu(h, state, p),
            control(h, state, p.cancel, false)
          )
      );
  },
});
