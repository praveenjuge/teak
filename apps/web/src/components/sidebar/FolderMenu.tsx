import { useTranslations } from "@teak/i18n/react";
import {
  FOLDER_COLORS,
  type FolderColor,
  isFolderColor,
} from "@teak/shared/folders";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import * as UiSchema from "effect/ui/UiSchema";
import {
  ChevronRight,
  Circle,
  Ellipsis,
  FolderSearch,
  Palette,
  Pencil,
  Trash,
} from "vadivam";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { sidebarMenuActionClass } from "@/components/ui/sidebar";
import {
  FOLDER_DOT_CLASSES,
  type FolderSummary,
  folderColorLabel,
} from "@/lib/folders";

const popup =
  "bg-popover text-popover-foreground max-h-(--available-height) origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl border p-1 shadow-md outline-none transition-[opacity,scale] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0";
const positioner = "m-0 overflow-visible border-0 bg-transparent p-0";
const row =
  "relative flex cursor-default select-none items-center gap-2 rounded-md py-1.5 pr-2 text-sm outline-hidden [&_svg]:size-4 [&_svg]:shrink-0";
const normal =
  "data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg]:text-muted-foreground";
const Action = UiSchema.TaggedEnum({
  Toggle: { open: Schema.Boolean },
  Pick: { value: Schema.String },
  Submenu: { open: Schema.Boolean },
});
const ignore = {
  Highlighted: () => undefined,
  RequestedQuery: () => undefined,
  Settled: () => undefined,
};
const FolderActions = Html.component({
  name: "FolderActions",
  props: Schema.Struct({
    open: Schema.Boolean,
    mobile: Schema.Boolean,
    label: Schema.String,
    edit: Schema.String,
    search: Schema.NullOr(Schema.String),
    remove: Schema.String,
    color: Schema.String,
    colors: Schema.Array(
      Schema.Struct({
        value: Schema.String,
        label: Schema.String,
        checked: Schema.Boolean,
      })
    ),
  }),
  model: Schema.Boolean,
  message: Action,
  events: Action,
}).make({
  init: () => false,
  onPropsChange: (next, prev) =>
    prev.open && !next.open ? Action.Submenu({ open: false }) : undefined,
  update: ($, event) => (event._tag === "Submenu" ? event.open : $.emit(event)),
  view: (h, sub) => {
    const p = h.props;
    const items = [
      { value: "edit", label: p.edit },
      ...(p.search ? [{ value: "search", label: p.search }] : []),
      { value: "color", label: p.color },
      { value: "delete", label: p.remove },
    ];
    return Menu(h, {
      props: {
        open: p.open,
        items,
        side: p.mobile ? "bottom" : "right",
        align: p.mobile ? "end" : "start",
        sideOffset: 4,
      },
      onEmit: {
        ...ignore,
        RequestedOpen: () => Action.Toggle({ open: true }),
        RequestedClose: () => Action.Toggle({ open: false }),
        Picked: ({ value }) => Action.Pick({ value }),
      },
      view: (m) => {
        const colors = Menu(h, {
          props: { open: sub && p.open, items: p.colors, parentItem: "color" },
          onEmit: {
            ...ignore,
            RequestedOpen: () => Action.Submenu({ open: true }),
            RequestedClose: () => Action.Submenu({ open: false }),
            Picked: ({ value }) => Action.Pick({ value }),
          },
          view: (c) =>
            h.div.class("contents").children(
              m
                .item({
                  element: c.submenuTrigger(
                    h.div.class(row, normal, "pl-2 data-popup-open:bg-accent")
                  ),
                  value: "color",
                })
                .children(
                  Icon(h, Palette),
                  p.color,
                  Icon(h, ChevronRight, { class: "ml-auto" })
                ),
              c.positioner(h.div.class(positioner)).children(
                c.popup(h.div.class(popup, "w-40")).children(
                  c.radioGroup(h.div).children(
                    p.colors.map(({ value, label }) =>
                      c
                        .radioItem({
                          element: h.div.class(row, normal, "pl-8"),
                          value,
                        })
                        .children(
                          c
                            .radioItemIndicator({
                              element: h.span.class(
                                "absolute left-2 flex size-3.5 items-center justify-center"
                              ),
                              value,
                            })
                            ?.children(
                              Icon(h, Circle, {
                                class: "size-2 fill-current",
                              })
                            ),
                          h.span
                            .attr("aria-hidden", "true")
                            .class(
                              "inline-block size-2.5 shrink-0 rounded-full",
                              isFolderColor(value)
                                ? FOLDER_DOT_CLASSES[value]
                                : "border-muted-foreground/50 border-[1.5px]"
                            ),
                          label
                        )
                    )
                  )
                )
              )
            ),
        });
        return h.div.class("contents").children(
          m
            .trigger({
              element: h.button
                .attrs({
                  "aria-label": p.label,
                  "data-slot": "sidebar-menu-action",
                  "data-sidebar": "menu-action",
                  type: "button",
                })
                .class(sidebarMenuActionClass(true)),
            })
            .children(Icon(h, Ellipsis)),
          m.positioner(h.div.class(positioner)).children(
            m
              .popup(
                h.div
                  .class(popup, "w-48")
                  .attr("data-slot", "dropdown-menu-content")
              )
              .children(
                m
                  .item({
                    element: h.div.class(row, normal, "pl-2"),
                    value: "edit",
                  })
                  .children(Icon(h, Pencil), p.edit),
                p.search &&
                  m
                    .item({
                      element: h.div.class(row, normal, "pl-2"),
                      value: "search",
                    })
                    .children(Icon(h, FolderSearch), p.search),
                colors,
                m.separator(h.div.class("bg-border -mx-1 my-1 h-px")),
                m
                  .item({
                    element: h.div.class(
                      row,
                      "text-destructive pl-2 data-highlighted:bg-destructive/10 dark:data-highlighted:bg-destructive/20"
                    ),
                    value: "delete",
                  })
                  .children(Icon(h, Trash), p.remove)
              )
          )
        );
      },
    });
  },
});
export function FolderMenu({
  folder,
  open,
  mobile,
  label,
  onEdit,
  onDelete,
  onOpenChange,
  onColor,
}: {
  folder: FolderSummary;
  open: boolean;
  mobile: boolean;
  label: string;
  onEdit: (focusQuery: boolean) => void;
  onDelete: () => void;
  onOpenChange: (open: boolean) => void;
  onColor: (color: FolderColor | null) => void;
}) {
  const t = useTranslations("sidebar.folders");
  const tc = useTranslations("common");
  const tf = useTranslations("lib.folders");
  const smart = folder.kind === "smart";
  return (
    <EffectView
      component={FolderActions}
      onEmit={(event) => {
        if (event._tag === "Toggle") {
          onOpenChange(event.open);
        }
        if (event._tag !== "Pick") {
          return;
        }
        switch (event.value) {
          case "edit":
            onEdit(false);
            break;
          case "search":
            onEdit(true);
            break;
          case "delete":
            onDelete();
            break;
          case "none":
            onColor(null);
            break;
          default:
            if (isFolderColor(event.value)) {
              onColor(event.value);
            }
        }
      }}
      props={{
        open,
        mobile,
        label,
        edit: smart ? t("renameItem") : t("editItem"),
        search: smart ? t("editSearch") : null,
        remove: tc("delete"),
        color: t("color"),
        colors: [
          { value: "none", label: tf("colors.none"), checked: !folder.color },
          ...FOLDER_COLORS.map((value) => ({
            value,
            label: folderColorLabel(value, tf),
            checked: value === folder.color,
          })),
        ],
      }}
    />
  );
}
