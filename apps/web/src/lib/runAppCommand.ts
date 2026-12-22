import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { AppActionId } from "./appCommands";
import {
  paletteCardHref,
  paletteSearchAllHref,
  paletteShuffleHref,
  settingsDataHref,
} from "./commandPalette";
import { focusLibrarySearch, startNewNote } from "./keyboardShortcuts";
import { runLibraryCommand } from "./libraryCommands";
import { libraryViewHref } from "./libraryViews";
import { locationAtom, routerAtom } from "./routerAtom";
import {
  type AppCommand,
  closeOverlay,
  openOverlay,
  shortcutOverlaysAtom,
  shortcutsAreShown,
} from "./shortcutOverlays";
import { signOutOnce } from "./signOutOnce";
import { resolveTheme } from "./theme";
import {
  readThemePreference,
  setThemePreference,
  systemPrefersDark,
} from "./themePreference";

const goTo = (href: string) =>
  Effect.flatMap(AtomRegistry.AtomRegistry, (registry) => {
    const router = registry.get(routerAtom);
    // The same page with another search stays where it is scrolled.
    const { pathname } = registry.get(locationAtom);
    const resetScroll = !href.startsWith(`${pathname}?`);
    return router
      ? Effect.ignore(
          Effect.tryPromise(() => router.navigate({ href, resetScroll }))
        )
      : Effect.void;
  });

const newNote = Effect.suspend(() => {
  let href: string | undefined;
  startNewNote((view, options) => {
    href = libraryViewHref(view, options);
  });
  return href === undefined ? Effect.void : goTo(href);
});

/**
 * Flips light and dark. Flipping back to what the system uses goes back to
 * following the system, so one toggle never turns "System" off for good.
 */
const toggleTheme = Effect.sync(() => {
  const dark = systemPrefersDark();
  const next =
    resolveTheme(readThemePreference(), dark) === "dark" ? "light" : "dark";
  setThemePreference(next === resolveTheme("system", dark) ? "system" : next);
});

const actions: Record<
  AppActionId,
  Effect.Effect<unknown, never, AtomRegistry.AtomRegistry>
> = {
  commandPalette: openOverlay("palette"),
  emptyTrash: runLibraryCommand("emptyTrash"),
  export: goTo(settingsDataHref("export")),
  import: goTo(settingsDataHref("import")),
  keyboardShortcuts: openOverlay("shortcuts"),
  newNote,
  recordAudio: runLibraryCommand("recordAudio"),
  search: Effect.sync(focusLibrarySearch),
  shuffle: Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
    goTo(
      paletteShuffleHref(
        registry.get(locationAtom).pathname,
        window.location.search
      )
    )
  ),
  signOut: signOutOnce,
  toggleTheme,
  uploadFiles: runLibraryCommand("uploadFiles"),
};

/** Does what a shortcut, a palette row or a button asks for. */
export const runAppCommand = (command: AppCommand) =>
  Effect.flatMap(AtomRegistry.AtomRegistry, (registry) => {
    const { pathname } = registry.get(locationAtom);
    switch (command.kind) {
      case "action":
        return actions[command.id];
      case "card":
        return goTo(
          paletteCardHref(command.cardId, pathname, window.location.search)
        );
      case "search":
        return goTo(paletteSearchAllHref(command.query, pathname));
      default:
        return goTo(command.href);
    }
  });

/** Runs a command now, or once the list of shortcuts has closed for it. */
export const runAfterShortcuts = (command: AppCommand) =>
  Effect.flatMap(AtomRegistry.AtomRegistry, (registry) => {
    if (registry.get(shortcutOverlaysAtom).open !== "shortcuts") {
      return runAppCommand(command);
    }
    // Its code may still be on the way, and then nothing says it closed.
    return shortcutsAreShown()
      ? closeOverlay(command)
      : Effect.andThen(closeOverlay(), runAppCommand(command));
  });

/** What an overlay does once it has closed: its command, or focus back. */
export const overlayClosed = Effect.flatMap(
  AtomRegistry.AtomRegistry,
  (registry) => {
    const now = registry.get(shortcutOverlaysAtom);
    const { next, open, returnTo } = now;
    if (open) {
      return Effect.void;
    }
    registry.set(shortcutOverlaysAtom, {
      ...now,
      returnTo: null,
      next: null,
    });
    return next
      ? runAppCommand(next)
      : Effect.sync(() => {
          if (returnTo?.isConnected) {
            returnTo.focus({ preventScroll: true });
          }
        });
  }
);
