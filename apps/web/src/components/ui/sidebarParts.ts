import type * as Html from "effect/ui/html/Html";
import { skeleton } from "./parts";
import {
  sidebarGroupClass,
  sidebarMenuClass,
  sidebarMenuItemClass,
} from "./sidebarStyles";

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
    .class("sidebar-group-label", "sidebar-group-label-collapse")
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
      .class("sidebar-menu-skeleton")
      .children(
        skeleton(h, "sidebar-skeleton-icon"),
        skeleton(h, "sidebar-skeleton-text").style({ maxWidth: width })
      )
  );
