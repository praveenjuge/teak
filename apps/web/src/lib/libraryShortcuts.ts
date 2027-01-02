import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { openNewNote, openNewNoteWith } from "@/components/forms/composerState";
import {
  type AppActionId,
  appActionKey,
  GO_TO,
  GO_TO_TARGETS,
  goToSequence,
} from "./appCommands";
import { isCommandPaletteKey, shouldOpenPalette } from "./commandPalette";
import { followShortcuts, type KeyboardShortcut } from "./followShortcuts";
import { CARD_DIALOG_ATTRIBUTE } from "./keyboardShortcuts";
import { runAfterShortcuts, runAppCommand } from "./runAppCommand";
import { fire, listen, resource } from "./scoped";
import { closeOverlay, shortcutOverlaysAtom } from "./shortcutOverlays";

const KEY_ACTIONS = [
  "search",
  "newNote",
  "uploadFiles",
  "recordAudio",
] as const satisfies readonly AppActionId[];

/** The app's own keys, on every page, while the Scope is open. */
export const libraryShortcuts = Effect.flatMap(
  AtomRegistry.AtomRegistry,
  (registry) => {
    const run = (
      effect: Effect.Effect<unknown, never, AtomRegistry.AtomRegistry>
    ) =>
      fire(Effect.provideService(effect, AtomRegistry.AtomRegistry, registry));
    const opened = () => registry.get(shortcutOverlaysAtom).open;

    const shortcuts: readonly KeyboardShortcut[] = [
      ...KEY_ACTIONS.map((id) => ({
        keys: appActionKey(id),
        run: () => run(runAfterShortcuts({ kind: "action", id })),
      })),
      {
        alsoOver: CARD_DIALOG_ATTRIBUTE,
        keys: appActionKey("keyboardShortcuts"),
        run: () =>
          run(
            opened() === "shortcuts"
              ? closeOverlay()
              : runAppCommand({ kind: "action", id: "keyboardShortcuts" })
          ),
      },
      ...GO_TO_TARGETS.map((target) => ({
        keys: goToSequence(target),
        run: () =>
          run(
            runAfterShortcuts({ kind: "navigate", href: GO_TO[target].href })
          ),
      })),
    ];

    // Listens in the bubble phase, so a text editor's Cmd+K (edit a link)
    // runs first and prevents it.
    const paletteKey = (event: KeyboardEvent) => {
      if (opened() === "palette") {
        if (isCommandPaletteKey(event)) {
          event.preventDefault();
          run(closeOverlay());
        }
      } else if (shouldOpenPalette(event)) {
        event.preventDefault();
        run(runAfterShortcuts({ kind: "action", id: "commandPalette" }));
      }
    };

    return Effect.all(
      [
        // While the palette is loading, its keys must not reach the library.
        followShortcuts(() => (opened() === "palette" ? [] : shortcuts)),
        listen(document, "keydown", paletteKey),
        // End-to-end tests wait for this before they press a key.
        resource(() => {
          const { dataset } = document.documentElement;
          dataset.shortcutsReady = "";
          // N, and what was typed after it, before the app was here to listen.
          const early = dataset.earlyNote;
          if (early !== undefined) {
            delete dataset.earlyNote;
            run(early ? openNewNoteWith(early) : openNewNote);
          }
          return () => {
            delete dataset.shortcutsReady;
          };
        }),
      ],
      { discard: true }
    );
  }
);
