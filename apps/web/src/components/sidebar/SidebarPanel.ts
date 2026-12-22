import { Effect, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { SidebarRail } from "@/components/ui/SidebarRail";
import { Sidebar } from "@/lib/sidebar";
import {
  SidebarNav,
  SidebarNavEvent,
  SidebarNavProps,
  sidebarRequests,
} from "./SidebarNav";

const Drawer = Component.lazy("SidebarDrawer", () =>
  Effect.runPromise(
    Effect.map(
      Effect.tryPromise(() => import("./SidebarDrawer")),
      (module) => module.SidebarDrawer
    )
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
        .class("contents")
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
      .class("group text-sidebar-foreground hidden md:block")
      .children(
        h.div
          .attr("data-slot", "sidebar-gap")
          .class(
            "relative bg-transparent transition-[width] duration-150 ease-out group-data-[resizing]/sidebar-wrapper:transition-none",
            open ? "w-(--sidebar-width)" : "w-(--sidebar-width-icon)"
          ),
        h.div
          .attr("data-slot", "sidebar-container")
          .class(
            "group/sidebar-panel fixed inset-y-0 left-0 z-10 hidden h-svh w-(--sidebar-width) border-r transition-[left,right,width] duration-150 ease-out group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[resizing]/sidebar-wrapper:transition-none md:flex"
          )
          .children(
            SidebarNav(h, { key: "nav", ...nav }),
            SidebarRail(h, { key: "rail", props: {} })
          )
      );
  },
});
