import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { I18n } from "@/lib/i18n";
import {
  ExpandSidebar,
  ResizeSidebar,
  Sidebar,
  sidebarCommands,
} from "@/lib/sidebar";
import { clampSidebarWidth, SIDEBAR_DEFAULT_WIDTH } from "@/lib/sidebarState";

const Drag = Schema.Struct({
  startWidth: Schema.Number,
  startX: Schema.Number,
});
const Message = UiSchema.TaggedEnum({
  Clicked: {},
  DoubleClicked: {},
  Pressed: { x: Schema.Number },
  Moved: { x: Schema.Number },
  Released: { x: Schema.Number },
  Cancelled: {},
});

/**
 * The sidebar's edge: drag it to resize, double-click for the default width,
 * and click it to open the collapsed sidebar.
 */
export const SidebarRail = Html.component({
  name: "SidebarRail",
  model: Schema.Struct({ drag: Schema.NullOr(Drag) }),
  message: Message,
  reads: { i18n: I18n, sidebar: Sidebar },
})
  .make({
    init: () => ({ drag: null }),
    update: {
      Clicked: ($) =>
        $.reads.sidebar?.open ? $.model : $.run(ExpandSidebar.make({})),
      DoubleClicked: ($) =>
        $.reads.sidebar?.open
          ? $.run(
              ResizeSidebar.make({
                width: SIDEBAR_DEFAULT_WIDTH,
                dragging: false,
              })
            )
          : $.model,
      Pressed: ($, { x }) =>
        $.reads.sidebar
          ? $.evolve({ drag: { startWidth: $.reads.sidebar.width, startX: x } })
          : $.model,
      Moved: ($, { x }) => {
        const { drag } = $.model;
        return drag
          ? $.run(
              ResizeSidebar.make({
                width: clampSidebarWidth(drag.startWidth + x - drag.startX),
                dragging: true,
              })
            )
          : $.model;
      },
      Released: ($, { x }) => {
        const { drag } = $.model;
        // A click on the edge isn't a drag, so it keeps no width.
        return drag && $.reads.sidebar?.isResizing
          ? $.evolve({ drag: null }).run(
              ResizeSidebar.make({
                width: clampSidebarWidth(drag.startWidth + x - drag.startX),
                dragging: false,
              })
            )
          : $.evolve({ drag: null });
      },
      Cancelled: ($) => {
        const { drag } = $.model;
        return drag && $.reads.sidebar?.isResizing
          ? $.evolve({ drag: null }).run(
              ResizeSidebar.make({ width: drag.startWidth, dragging: false })
            )
          : $.evolve({ drag: null });
      },
    },
    view: (h, { drag }) => {
      const t = h.reads.i18n.t("ui");
      const open = h.reads.sidebar?.open ?? true;
      return h.button
        .attrs({
          "aria-label": open ? t("resizeSidebar") : t("expandSidebar"),
          "data-sidebar": "rail",
          "data-slot": "sidebar-rail",
          tabindex: "-1",
          title: open ? t("resizeSidebarHint") : t("expandSidebar"),
          type: "button",
        })
        .class(
          "hover:after:bg-sidebar-border group-data-[resizing]/sidebar-wrapper:after:bg-sidebar-ring absolute inset-y-0 -right-3 z-20 hidden w-3 -translate-x-1/2 touch-none transition-colors ease-out after:absolute after:inset-y-0 after:left-1/2 after:w-px after:transition-colors sm:flex",
          open ? "cursor-col-resize" : "cursor-e-resize"
        )
        .on("click", Message.Clicked())
        .on("dblclick", Message.DoubleClicked())
        .on(
          "pointerdown",
          ({ button, x }) =>
            open && button === 0 ? Message.Pressed({ x }) : undefined,
          { capturePointer: true, preventDefault: true }
        )
        .on("pointermove", ({ x }) => (drag ? Message.Moved({ x }) : undefined))
        .on("pointerup", ({ x }) =>
          drag ? Message.Released({ x }) : undefined
        )
        .on("pointercancel", () => (drag ? Message.Cancelled() : undefined));
    },
  })
  .pipe(Component.provide(sidebarCommands));
