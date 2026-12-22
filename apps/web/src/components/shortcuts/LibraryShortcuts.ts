import { Effect, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { libraryShortcuts } from "@/lib/libraryShortcuts";
import { loadPart } from "@/lib/loadPart";
import { whenIdle } from "@/lib/scoped";
import { Overlays } from "@/lib/shortcutsList";
import { ShortcutsDialog } from "./ShortcutsDialog";

const Palette = Component.lazy("CommandPalette", () =>
  loadPart(
    () => import("../command-palette/CommandPalette"),
    (module) => module.CommandPalette
  )
);

/**
 * The app's keys, on every page, and the palette's code once the browser is
 * idle, so it opens at once.
 */
export const shortcutServices = Effect.andThen(
  libraryShortcuts,
  whenIdle(Effect.tryPromise(Palette.preload))
);

/** The command palette and the list of shortcuts. */
export const LibraryShortcuts = Html.component({
  name: "LibraryShortcuts",
  model: Schema.Null,
  message: Schema.Never,
  reads: { overlays: Overlays },
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div
      .class("contents")
      .children(
        h.reads.overlays.searched && Palette(h, { key: "palette", props: {} }),
        ShortcutsDialog(h, { key: "shortcuts", props: {} })
      ),
});
