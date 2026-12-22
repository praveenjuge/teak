import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as UiSchema from "effect/ui/UiSchema";
import { dialogBackdrop } from "@/components/ui/dialogStyles";
import { I18n } from "@/lib/i18n";
import { CloseSidebarDrawer, Sidebar, sidebarCommands } from "@/lib/sidebar";
import {
  SidebarNav,
  SidebarNavEvent,
  SidebarNavProps,
  sidebarRequests,
} from "./SidebarNav";

const Message = UiSchema.TaggedEnum({
  Closed: {},
  ...sidebarRequests,
});

/** The sidebar on a phone, in a drawer over the page. */
export const SidebarDrawer = Html.component({
  name: "SidebarDrawer",
  props: SidebarNavProps,
  model: Schema.Null,
  message: Message,
  events: SidebarNavEvent,
  reads: { i18n: I18n, sidebar: Sidebar },
})
  .make({
    init: () => null,
    update: {
      Closed: ($) => $.run(CloseSidebarDrawer.make({})),
      PickedNew: ($, event) => $.emit(SidebarNavEvent.PickedNew(event)),
      RequestedDialog: ($, event) =>
        $.emit(SidebarNavEvent.RequestedDialog(event)),
    },
    view: (h) => {
      const t = h.reads.i18n.t("ui");
      return Dialog(h, {
        props: { open: h.reads.sidebar?.openMobile ?? false },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => Message.Closed(),
          Settled: () => undefined,
        },
        view: (d) => {
          const portal = d.portal(h.div);
          if (!portal) {
            return h.div.class("contents").children();
          }
          return portal.children(
            d
              .backdrop(
                h.div
                  .attr("data-slot", "sheet-overlay")
                  .class(dialogBackdrop, "bg-black/40")
              )
              ?.children(),
            d
              .popup(
                h.div
                  .attrs({ "data-slot": "sidebar", "data-mobile": "true" })
                  .class(
                    "bg-sidebar text-sidebar-foreground fixed inset-y-0 left-0 h-full w-72 max-w-full border-r shadow-lg outline-none transition-transform duration-200 motion-reduce:transition-none data-starting-style:-translate-x-full data-ending-style:-translate-x-full"
                  )
              )
              .children(
                d.title(h.h2.class("sr-only")).children(t("menu")),
                d
                  .description(h.p.class("sr-only"))
                  .children(t("menuDescription")),
                SidebarNav(h, {
                  key: "nav",
                  props: h.props,
                  onEmit: {
                    PickedNew: (event) => Message.PickedNew(event),
                    RequestedDialog: (event) => Message.RequestedDialog(event),
                  },
                })
              )
          );
        },
      });
    },
  })
  .pipe(Component.provide(sidebarCommands));
