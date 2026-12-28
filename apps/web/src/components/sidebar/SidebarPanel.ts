import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { SidebarRail } from "@/components/ui/SidebarRail";
import { loadPart } from "@/lib/loadPart";
import { Sidebar } from "@/lib/sidebar";
import {
  SidebarNav,
  SidebarNavEvent,
  SidebarNavProps,
  sidebarRequests,
} from "./SidebarNav";

const Drawer = Component.lazy("SidebarDrawer", () =>
  loadPart(
    () => import("./SidebarDrawer"),
    (module) => module.SidebarDrawer
  )
);

const Message = UiSchema.TaggedEnum(sidebarRequests);
type Request = typeof SidebarNavEvent.Type;

/** The app's sidebar: a panel beside the page, or a drawer on a phone. */
export const SidebarPanel = Html.component({
  name: "SidebarPanel",
  props: SidebarNavProps,
  model: Schema.Null,
  message: Message,
  events: SidebarNavEvent,
  reads: { sidebar: Sidebar },
}).make({
  init: () => null,
  update: {
    PickedNew: ($, event) => $.emit(SidebarNavEvent.PickedNew(event)),
    RequestedDialog: ($, event) =>
      $.emit(SidebarNavEvent.RequestedDialog(event)),
  },
  view: (h) => {
    const { sidebar } = h.reads;
    const nav = {
      props: h.props,
      onEmit: {
        PickedNew: (event: Extract<Request, { _tag: "PickedNew" }>) =>
          Message.PickedNew(event),
        RequestedDialog: (
          event: Extract<Request, { _tag: "RequestedDialog" }>
        ) => Message.RequestedDialog(event),
      },
    };
    if (sidebar?.isMobile) {
      return h.div
        .key("drawer")
        .class("no-box")
        .children(Drawer(h, { key: "drawer", ...nav }));
    }
    const open = sidebar?.open ?? true;
    return h.div
      .key("panel")
      .attrs({
        "data-collapsible": open ? "" : "icon",
        "data-side": "left",
        "data-slot": "sidebar",
        "data-state": open ? "expanded" : "collapsed",
      })
      .class("sidebar-panel")
      .children(
        h.div
          .attr("data-slot", "sidebar-gap")
          .class(
            "sidebar-gap",
            open ? "sidebar-gap-open" : "sidebar-gap-icons"
          ),
        h.div
          .attr("data-slot", "sidebar-container")
          .class("sidebar-container")
          .children(
            SidebarNav(h, { key: "nav", ...nav }),
            SidebarRail(h, { key: "rail", props: {} })
          )
      );
  },
});
