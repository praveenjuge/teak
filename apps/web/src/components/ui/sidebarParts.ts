import type * as Html from "effect/ui/html/Html";
import { Tooltip } from "effect/ui/kit/Tooltip";
import type * as View from "effect/ui/View";
import { skeleton } from "./parts";
import {
  sidebarGroupClass,
  sidebarMenuClass,
  sidebarMenuItemClass,
} from "./sidebarStyles";
import { tooltipArrow, tooltipPopup, tooltipPositioner } from "./tooltipStyles";

/** A labelled group of the sidebar, in Effect UI. */
export const sidebarGroup = <M>(h: Html.H<M>, className?: string) =>
  h.div
    .attrs({ "data-sidebar": "group", "data-slot": "sidebar-group" })
    .class(sidebarGroupClass, className);

export const sidebarGroupLabel = <M>(h: Html.H<M>, label: string) =>
  h.div
    .attrs({
      "data-sidebar": "group-label",
      "data-slot": "sidebar-group-label",
    })
    .class(
      "text-sidebar-foreground/60 flex h-6 shrink-0 items-center rounded-md px-[9px] text-[11px] font-medium transition-[margin,opacity] duration-150 ease-out",
      "group-data-[collapsible=icon]:-mt-6 group-data-[collapsible=icon]:opacity-0"
    )
    .children(label);

export const sidebarMenu = <M>(h: Html.H<M>) =>
  h.ul
    .attrs({ "data-sidebar": "menu", "data-slot": "sidebar-menu" })
    .class(sidebarMenuClass);

export const sidebarMenuItem = <M>(h: Html.H<M>) =>
  h.li
    .attrs({ "data-sidebar": "menu-item", "data-slot": "sidebar-menu-item" })
    .class(sidebarMenuItemClass);

export const sidebarMenuSkeleton = <M>(h: Html.H<M>, width: string) =>
  sidebarMenuItem(h).children(
    h.div
      .attrs({
        "data-sidebar": "menu-skeleton",
        "data-slot": "sidebar-menu-skeleton",
      })
      .class("flex h-7 items-center gap-2 rounded-md px-[9px]")
      .children(
        skeleton(h, "size-3.5 rounded-md"),
        skeleton(h, "h-3 flex-1").style({ maxWidth: width })
      )
  );

/**
 * One row of the sidebar, named by a tooltip while the sidebar is collapsed to
 * icons. Off otherwise: an open tooltip would take the drawer's first Escape.
 */
export const sidebarRow = <M, R>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly label: string;
    readonly note?: string | undefined;
    readonly collapsed: boolean;
    readonly tipOpen: boolean;
    readonly onTip: (open: boolean) => M;
    readonly view: (
      trigger: View.Part<"a" | "button", []>,
      popup: View.Content<M, never>
    ) => View.Content<M, R>;
  }
) =>
  Tooltip(h, {
    key: options.key,
    props: {
      delay: 0,
      disabled: !options.collapsed,
      disableHoverablePopup: true,
      open: options.collapsed && options.tipOpen,
      side: "right",
    },
    onEmit: {
      RequestedOpen: () => options.onTip(true),
      RequestedClose: () => options.onTip(false),
    },
    view: (tip) =>
      options.view(
        tip.trigger,
        tip
          .positioner(h.div.class(tooltipPositioner))
          .children(
            tip
              .popup(
                h.div.attr("data-slot", "tooltip-content").class(tooltipPopup)
              )
              .children(
                h.span.attr("dir", "auto").children(options.label),
                options.note &&
                  h.span
                    .class("tabular-nums opacity-60")
                    .children(options.note),
                tip.arrow(h.div.class(tooltipArrow))
              )
          )
      ),
  });
