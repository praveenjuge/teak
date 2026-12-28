import { FOLDER_COLORS } from "@teak/shared/cards/folders";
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
import { Icon } from "@/components/ui/Icon";
import { sidebarMenuActionClass } from "@/components/ui/sidebarStyles";
import { FOLDER_DOT_CLASSES, folderColorLabel } from "@/lib/folders";
import { I18n } from "@/lib/i18n";

const popup =
  "bg-popover text-popover-foreground max-h-(--available-height) origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl border p-1 shadow-md outline-none transition-[opacity,scale] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0";
const positioner = "m-0 overflow-visible border-0 bg-transparent p-0";
const row =
  "relative flex cursor-default select-none items-center gap-2 rounded-md py-1.5 pr-2 text-sm outline-hidden [&_svg]:size-4 [&_svg]:shrink-0";
const normal =
  "data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg]:text-muted-foreground";
const Color = Schema.NullOr(Schema.Literals(FOLDER_COLORS));
const Picked = {
  Toggled: { open: Schema.Boolean },
  PickedEdit: { focusQuery: Schema.Boolean },
  PickedColor: { color: Color },
  PickedDelete: {},
};
const Event = UiSchema.TaggedEnum(Picked);
const Action = UiSchema.TaggedEnum({
  ...Picked,
  Submenu: { open: Schema.Boolean },
});
const ignore = {
  Highlighted: () => undefined,
  RequestedQuery: () => undefined,
  Settled: () => undefined,
};

const pick = (value: string) => {
  switch (value) {
    case "edit":
      return Action.PickedEdit({ focusQuery: false });
    case "search":
      return Action.PickedEdit({ focusQuery: true });
    case "delete":
      return Action.PickedDelete();
    default:
      return;
  }
};

/** A folder's menu in the sidebar: rename, its search, its color, delete. */
export const FolderMenu = Html.component({
  name: "FolderMenu",
  props: Schema.Struct({
    color: Color,
    label: Schema.String,
    mobile: Schema.Boolean,
    open: Schema.Boolean,
    smart: Schema.Boolean,
  }),
  model: Schema.Boolean,
  message: Action,
  events: Event,
  reads: { i18n: I18n },
}).make({
  init: () => false,
  onPropsChange: (next, prev) =>
    prev.open && !next.open ? Action.Submenu({ open: false }) : undefined,
  update: ($, event) => (event._tag === "Submenu" ? event.open : $.emit(event)),
  view: (h, sub) => {
    const p = h.props;
    const t = h.reads.i18n.t("sidebar.folders");
    const tf = h.reads.i18n.t("lib.folders");
    const edit = p.smart ? t("renameItem") : t("editItem");
    const search = p.smart && t("editSearch");
    const color = t("color");
    const remove = h.reads.i18n.t("common")("delete");
    const items = [
      { value: "edit", label: edit },
      ...(search ? [{ value: "search", label: search }] : []),
      { value: "color", label: color },
      { value: "delete", label: remove },
    ];
    const swatches = [null, ...FOLDER_COLORS].map((value) => ({
      checked: value === p.color,
      color: value,
      label: value ? folderColorLabel(value, tf) : tf("colors.none"),
      value: value ?? "none",
    }));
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
        RequestedOpen: () => Action.Toggled({ open: true }),
        RequestedClose: () => Action.Toggled({ open: false }),
        Picked: ({ value }) => pick(value),
      },
      view: (m) => {
        const colors = Menu(h, {
          props: { open: sub && p.open, items: swatches, parentItem: "color" },
          onEmit: {
            ...ignore,
            RequestedOpen: () => Action.Submenu({ open: true }),
            RequestedClose: () => Action.Submenu({ open: false }),
            Picked: ({ value }) => {
              const swatch = swatches.find((item) => item.value === value);
              return swatch && Action.PickedColor({ color: swatch.color });
            },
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
                  color,
                  Icon(h, ChevronRight, { class: "ml-auto" })
                ),
              c.positioner(h.div.class(positioner)).children(
                c.popup(h.div.class(popup, "w-40")).children(
                  c.radioGroup(h.div).children(
                    swatches.map(({ color: swatch, label, value }) =>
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
                              swatch
                                ? FOLDER_DOT_CLASSES[swatch]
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
                  .children(Icon(h, Pencil), edit),
                search &&
                  m
                    .item({
                      element: h.div.class(row, normal, "pl-2"),
                      value: "search",
                    })
                    .children(Icon(h, FolderSearch), search),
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
                  .children(Icon(h, Trash), remove)
              )
          )
        );
      },
    });
  },
});
