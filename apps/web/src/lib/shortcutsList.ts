import { Layer } from "effect";
import * as Command from "effect/ui/Command";
import * as UiAtom from "effect/ui/UiAtom";
import { inRegistry } from "./inRegistry";
import { overlayClosed, runAppCommand } from "./runAppCommand";
import { closeOverlay, shortcutOverlaysAtom } from "./shortcutOverlays";

/** What a component lists in `reads` to know what is open over the page. */
export const Overlays = UiAtom.share(shortcutOverlaysAtom, {
  name: "ShortcutOverlays",
});

/** Lists the keyboard shortcuts. */
export class OpenShortcuts extends Command.Service<OpenShortcuts>()(
  "@teak/web/OpenShortcuts",
  {}
) {
  static readonly layer = this.toLayer(
    inRegistry(() => runAppCommand({ kind: "action", id: "keyboardShortcuts" }))
  );
}

class CloseShortcuts extends Command.Service<CloseShortcuts>()(
  "@teak/web/CloseShortcuts",
  {}
) {
  static readonly layer = this.toLayer(inRegistry(() => closeOverlay()));
}

class ShortcutsClosed extends Command.Service<ShortcutsClosed>()(
  "@teak/web/ShortcutsClosed",
  {}
) {
  static readonly layer = this.toLayer(inRegistry(() => overlayClosed));
}

export const closeShortcuts = () => CloseShortcuts.make();
export const finishShortcuts = () => ShortcutsClosed.make();
export const shortcutsListCommands = Layer.mergeAll(
  CloseShortcuts.layer,
  ShortcutsClosed.layer
);
