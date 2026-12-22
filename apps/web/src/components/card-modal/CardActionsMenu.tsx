import { useTranslations } from "@teak/i18n/react";
import { doneActionLabel } from "@teak/shared/linkCategories";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import { useEffectEvent, useRef, useState } from "react";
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
  LoaderCircle,
  Pin,
  PinOff,
  RefreshCw,
  Sparkles,
  Trash,
} from "vadivam";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import type { ClientCard } from "@/lib/cardTypes";
import { listen, useScopedLayout } from "@/lib/scoped";
import type { RunnableCardActionId } from "../../hooks/useCardActions";
import {
  type CardActionId,
  cardActionAvailable,
  cardActionLabel,
  cardActionShortcut,
} from "../../lib/cardActions";
import { matchesMenuShortcut } from "../../lib/menuShortcuts";
import { ACTION_CELL_CLASS } from "./CardSidebarHeader";
import { HEADER_ICON_CLASS } from "./HeaderIconButton";

export interface SavePdfControl {
  isSaving: boolean;
  save: () => void;
}

interface CardActionsMenuProps {
  canCopy: boolean;
  canDownload: boolean;
  card: ClientCard;
  isDownloading?: boolean;
  isMobile: boolean;
  isReprocessing?: boolean;
  onAction: (action: RunnableCardActionId) => void;
  onCopy: () => void;
  onDownload: () => void;
  onMoreLikeThis?: (cardId: string) => void;
  onOpenFolders: () => void;
  onReprocess?: () => void;
  savePdf?: SavePdfControl;
  trigger: "cell" | "icon";
}

export function CardActionsMenu({
  canCopy,
  canDownload,
  card,
  isDownloading,
  isMobile,
  isReprocessing,
  onAction: act,
  onCopy: copyCard,
  onDownload: downloadFile,
  onMoreLikeThis,
  onOpenFolders: openFoldersFromMenu,
  onReprocess,
  savePdf,
  trigger,
}: CardActionsMenuProps) {
  const t = useTranslations("cardModal");
  const tMenu = useTranslations("cards.menu");
  const isDeleted = Boolean(card.isDeleted);
  const can = (action: CardActionId) => cardActionAvailable(action, card);
  const canToggleDone = can("done");
  const isDone = Boolean(card.completedAt);
  const doneVerb = doneActionLabel(card.linkCategory);
  const doneMenuLabel = isDone
    ? t("done.markAsNot", { verb: doneVerb })
    : t("done.markAs", { verb: doneVerb });
  const toggleFavorite = () => act("favorite");
  const toggleDone = () => act("done");
  const shortcut = (action: CardActionId) => cardActionShortcut(action);
  const actionLabel = (action: CardActionId) => {
    const label = cardActionLabel(action, card);
    return label ? tMenu(label) : "";
  };
  const favoriteLabel = actionLabel("favorite");
  const copyLabel = actionLabel("copy");

  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  const pendingFolders = useRef<boolean>(false);
  const host = useRef<HTMLDivElement>(null);
  const items: (typeof Item.Type & { group: string; run: () => void })[] = [];
  const add = (
    group: "organize" | "clipboard" | "download" | "details" | "actions",
    value: (typeof Item.Type)["value"],
    label: string,
    run: () => void,
    options: Partial<
      Pick<typeof Item.Type, "disabled" | "busy" | "active">
    > = {},
    key?: CardActionId
  ) => {
    const binding = key && shortcut(key);
    items.push({
      value,
      label,
      run,
      ...options,
      separator: items.length > 0 && items.at(-1)?.group !== group,
      group,
      keys: binding?.keys,
      keyLabel: group === "actions" ? binding?.label : undefined,
    });
  };
  if (isMobile && !isDeleted) {
    add("organize", "favorite", favoriteLabel, toggleFavorite, {}, "favorite");
    if (canToggleDone) {
      add(
        "organize",
        "done",
        doneMenuLabel,
        toggleDone,
        { active: isDone },
        "done"
      );
    }
    add("organize", "folder", t("menu.addToFolder"), () => {
      pendingFolders.current = true;
    });
  }
  if (isMobile && canCopy) {
    add("clipboard", "copy", copyLabel, copyCard, {}, "copy");
  }
  if (canDownload && card.url) {
    add("download", "download", t("menu.download"), downloadFile, {
      disabled: isDownloading,
    });
  }
  if (savePdf && !isDeleted) {
    add(
      "download",
      "pdf",
      savePdf.isSaving ? t("menu.savingPdf") : t("menu.savePdf"),
      savePdf.save,
      { disabled: savePdf.isSaving, busy: savePdf.isSaving }
    );
  }
  if (!isDeleted) {
    if (onMoreLikeThis) {
      add("details", "similar", t("menu.moreLikeThis"), () =>
        onMoreLikeThis(card.id)
      );
    }
    if (onReprocess) {
      add("details", "refresh", t("menu.refreshDetails"), onReprocess, {
        disabled: isReprocessing,
        busy: isReprocessing,
      });
    }
    for (const action of ["pin", "archive", "moveToTrash"] as const) {
      if (can(action)) {
        add(
          "actions",
          action,
          actionLabel(action),
          () => act(action),
          {
            active:
              (action === "pin" && !!card.isPinned) ||
              (action === "archive" && !!card.isArchived),
          },
          action
        );
      }
    }
  }
  const findShortcut = useEffectEvent((event: KeyboardEvent) =>
    items.find((item) => item.keys && matchesMenuShortcut(item.keys, event))
  );
  // The surrounding dialog and Menu's typeahead both see keys before bubbling.
  useScopedLayout(() => {
    if (!open) {
      return Effect.void;
    }
    return listen(
      window,
      "keydown",
      (event: KeyboardEvent) => {
        if (
          event.isComposing ||
          event.defaultPrevented ||
          !(
            event.target instanceof Node && host.current?.contains(event.target)
          )
        ) {
          return;
        }
        const action = findShortcut(event);
        if (event.key !== "Escape" && !action) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (action && (event.repeat || action.disabled)) {
          return;
        }
        setOpen(false);
        host.current
          ?.querySelector<HTMLButtonElement>(
            '[data-slot="dropdown-menu-trigger"]'
          )
          ?.focus({ preventScroll: true });
        action?.run();
      },
      { capture: true }
    );
  }, [open]);
  if (!items.length) {
    return null;
  }
  return (
    <div className="contents" ref={host}>
      <EffectView
        component={Actions}
        onEmit={(event) => {
          switch (event._tag) {
            case "Toggle":
              setOpen(event.open);
              break;
            case "Pick": {
              const action = items.find((item) => item.value === event.value);
              if (action && !action.disabled) {
                action.run();
              }
              break;
            }
            case "Closed":
              if (pendingFolders.current) {
                pendingFolders.current = false;
                openFoldersFromMenu();
              }
              break;
            default:
              break;
          }
        }}
        props={{
          open,
          label: t("menu.moreActions"),
          caption: trigger === "cell" ? tc("more") : undefined,
          items: items.map(({ run, group, ...data }) => data),
          hint: isMobile
            ? []
            : t
                .markup("menu.shortcutsHint", {
                  kbd: (key) => `<kbd>${key}</kbd>`,
                })
                .split(/<\/?kbd>/),
        }}
      />
    </div>
  );
}

const Item = Schema.Struct({
  value: Schema.Literals([
    "favorite",
    "folder",
    "done",
    "copy",
    "download",
    "pdf",
    "similar",
    "refresh",
    "pin",
    "archive",
    "moveToTrash",
  ]),

  label: Schema.String,
  keys: Schema.optional(Schema.String),
  keyLabel: Schema.optional(Schema.String),
  separator: Schema.Boolean,
  disabled: Schema.optional(Schema.Boolean),
  busy: Schema.optional(Schema.Boolean),
  active: Schema.optional(Schema.Boolean),
});
const Message = UiSchema.TaggedEnum({
  Toggle: { open: Schema.Boolean },
  Pick: { value: Schema.String },
  Closed: {},
  Tip: { open: Schema.Boolean },
});
const icons = {
  favorite: Heart,
  folder: FolderPlus,
  done: Circle,
  copy: Copy,
  download: Download,
  pdf: FileDown,
  similar: Sparkles,
  refresh: RefreshCw,
  pin: Pin,
  archive: Archive,
  moveToTrash: Trash,
};
function menuIcon(item: typeof Item.Type) {
  if (item.busy) {
    return LoaderCircle;
  }
  if (item.active) {
    if (item.value === "pin") {
      return PinOff;
    }
    if (item.value === "archive") {
      return ArchiveArrowUp;
    }
    if (item.value === "done") {
      return CircleCheck;
    }
  }
  return icons[item.value];
}
const Actions = Html.component({
  name: "CardActionsMenu",
  props: Schema.Struct({
    open: Schema.Boolean,
    label: Schema.String,
    caption: Schema.optional(Schema.String),
    items: Schema.Array(Item),
    hint: Schema.Array(Schema.String),
  }),
  model: Schema.Boolean,
  message: Message,
  events: Message,
}).make({
  init: () => false,
  update: ($, event) => (event._tag === "Tip" ? event.open : $.emit(event)),
  view: (h, showTip) => {
    const { open, items, label, caption, hint } = h.props;
    return Menu(h, {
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
        RequestedOpen: () => Message.Toggle({ open: true }),
        RequestedClose: () => Message.Toggle({ open: false }),
        Picked: ({ value }) => Message.Pick({ value }),
        Settled: ({ open }) => (open ? undefined : Message.Closed()),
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
            RequestedOpen: () => Message.Tip({ open: true }),
            RequestedClose: () => Message.Tip({ open: false }),
          },
          view: (tip) =>
            h.div.class("contents").children(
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
                        caption ? ACTION_CELL_CLASS : HEADER_ICON_CLASS,
                        caption &&
                          "text-muted-foreground hover:text-foreground",
                        open && "bg-muted text-foreground"
                      )
                  ),
                })
                .children(
                  Icon(h, Ellipsis),
                  caption &&
                    h.span
                      .attr("aria-hidden", "true")
                      .class("max-w-full truncate text-[11px]")
                      .children(caption)
                ),
              tip
                .positioner(
                  h.div.class(
                    "m-0 overflow-visible border-0 bg-transparent p-0"
                  )
                )
                .children(
                  tip
                    .popup(
                      h.div
                        .attr("data-slot", "tooltip-content")
                        .class(
                          "bg-foreground text-background w-fit rounded-md px-3 py-1.5 text-xs text-balance"
                        )
                    )
                    .children(
                      label,
                      tip.arrow(
                        h.div.class(
                          "bg-foreground z-50 size-2.5 rotate-45 rounded-[2px] data-[side=bottom]:-top-1 data-[side=top]:-bottom-1"
                        )
                      )
                    )
                )
            ),
        });
        const rows = items.flatMap((item) => [
          item.separator &&
            m.separator(h.div.class("bg-border -mx-1 my-1 h-px")),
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
                  "relative flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-hidden data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
                  item.value === "moveToTrash"
                    ? "text-destructive data-highlighted:bg-destructive/10 dark:data-highlighted:bg-destructive/20"
                    : "data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg]:text-muted-foreground"
                ),
            })
            .children(
              Icon(h, menuIcon(item), {
                class: item.busy ? "animate-spin" : undefined,
              }),
              item.label,
              item.keyLabel &&
                h.span
                  .attr("aria-hidden", "true")
                  .class(
                    "text-muted-foreground ml-auto text-xs tracking-widest"
                  )
                  .children(item.keyLabel)
            ),
        ]);
        const popup = m
          .popup(
            h.div
              .attr("data-slot", "dropdown-menu-content")
              .class(
                "bg-popover text-popover-foreground max-h-(--available-height) w-60 overflow-y-auto rounded-xl border p-1 shadow-md outline-none"
              )
          )
          .children(
            rows,
            hint.length > 0 &&
              h.div
                .class(
                  "text-muted-foreground mt-1 border-t px-2 pt-2 pb-1.5 text-xs font-normal"
                )
                .children(
                  hint.map((part, i) =>
                    i % 2 ? h.kbd.class("font-sans").children(part) : part
                  )
                )
          );
        return h.div
          .class("contents")
          .children(
            trigger,
            m
              .positioner(
                h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")
              )
              .children(popup)
          );
      },
    });
  },
});
