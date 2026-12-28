import { Effect } from "effect";
import * as Component from "effect/ui/Component";
import { loadPart } from "@/lib/loadPart";

// Menus whose code the first page leaves out. One added here is ready before
// its button is pressed; elsewhere, its first open waits for a download.

export const CardMenu = Component.lazy("GridCardActions", () =>
  loadPart(
    () => import("./cards/CardMenu"),
    (module) => module.CardMenu
  )
);
export const FilterMenu = Component.lazy("FilterMenu", () =>
  loadPart(
    () => import("./search/FilterMenu"),
    (module) => module.FilterMenu
  )
);
export const FolderMenu = Component.lazy("FolderMenu", () =>
  loadPart(
    () => import("./sidebar/FolderMenu"),
    (module) => module.FolderMenu
  )
);
export const NewActions = Component.lazy("NewMenu", () =>
  loadPart(
    () => import("./forms/NewActions"),
    (module) => module.NewActions
  )
);

/** Gets every menu's code, for when the browser is idle. */
export const preloadMenus = Effect.forEach(
  [CardMenu, FilterMenu, FolderMenu, NewActions],
  (menu) => Effect.ignore(Effect.tryPromise(() => menu.preload())),
  { concurrency: "unbounded", discard: true }
);
