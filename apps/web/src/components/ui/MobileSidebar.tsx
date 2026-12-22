import { useTranslations } from "@teak/i18n/react";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { type ReactNode, useId, useState } from "react";
import { createPortal } from "react-dom";
import { dialogBackdrop } from "./dialogStyles";
import { EffectView } from "./EffectView";

const Action = UiSchema.TaggedEnum({ Ready: {}, Close: {}, Closed: {} });
const ready = Mount.make("SidebarContent", {}, (_node: HTMLDivElement) =>
  Effect.succeed(Action.Ready())
);

const Drawer = Html.component({
  name: "MobileSidebar",
  props: Schema.Struct({
    open: Schema.Boolean,
    side: Schema.Literals(["left", "right"]),
    title: Schema.String,
    description: Schema.String,
    contentId: Schema.String,
  }),
  model: Schema.Struct({}),
  message: Action,
  events: Action,
}).make({
  init: () => ({}),
  update: ($, event) => $.emit(event),
  view: (h) =>
    Dialog(h, {
      props: { open: h.props.open },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Action.Close(),
        Settled: ({ open }) => (open ? undefined : Action.Closed()),
      },
      view: (d) => {
        const portal = d.portal(h.div);
        if (!portal) {
          return h.div.class("contents").children();
        }
        const overlay = d
          .backdrop(
            h.div
              .attr("data-slot", "sheet-overlay")
              .class(dialogBackdrop, "bg-black/40")
          )
          ?.children();
        const panel = d
          .popup(
            h.div
              .attrs({
                "data-slot": "sidebar",
                "data-mobile": "true",
                "data-sidebar": "sidebar",
              })
              .class(
                "bg-sidebar text-sidebar-foreground fixed inset-y-0 h-full w-72 max-w-full shadow-lg outline-none transition-transform duration-200 motion-reduce:transition-none",
                h.props.side === "left"
                  ? "left-0 border-r data-starting-style:-translate-x-full data-ending-style:-translate-x-full"
                  : "right-0 border-l data-starting-style:translate-x-full data-ending-style:translate-x-full"
              )
              .style({ "--sidebar-width": "18rem" })
          )
          .children(
            d.title(h.h2.class("sr-only")).children(h.props.title),
            d.description(h.p.class("sr-only")).children(h.props.description),
            h.div
              .attr("id", h.props.contentId)
              .class("contents")
              .onMount(ready())
              .children()
          );
        return portal.children(overlay, panel);
      },
    }),
});

// Start on the current page's item. The logo also links to the current page on
// Home, so match the item marked active. Dialog places focus on `autofocus`
// when it opens after this content arrives.
function focusCurrentView(nav: HTMLElement | null) {
  const target =
    nav?.querySelector<HTMLElement>(
      '[data-sidebar="menu-button"][data-active="true"]'
    ) ?? nav?.querySelector<HTMLElement>("a,button:not(:disabled)");
  target?.setAttribute("autofocus", "");
  target?.focus({ preventScroll: true });
}

export function MobileSidebar({
  open,
  onOpenChange,
  side,
  children,
  finalFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side: "left" | "right";
  children: ReactNode;
  finalFocus?: () => HTMLElement | boolean;
}) {
  const t = useTranslations("ui");
  const contentId = useId();
  const [content, setContent] = useState<HTMLElement | null>(null);
  return (
    <>
      <EffectView
        component={Drawer}
        onEmit={(event) => {
          if (event._tag === "Ready") {
            setContent(document.getElementById(contentId));
          } else if (event._tag === "Close") {
            onOpenChange(false);
          } else if (!open) {
            setContent(null);
            const target = finalFocus?.();
            if (target instanceof HTMLElement) {
              target.focus({ preventScroll: true });
            }
          }
        }}
        props={{
          open,
          side,
          contentId,
          title: t("menu"),
          description: t("menuDescription"),
        }}
      />
      {content !== null &&
        createPortal(
          <nav
            aria-label={t("menu")}
            className="flex h-full w-full flex-col"
            ref={focusCurrentView}
          >
            {children}
          </nav>,
          content
        )}
    </>
  );
}
