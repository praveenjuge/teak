import { Effect, Layer, Schema } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import * as UiAtom from "effect/ui/UiAtom";
import {
  changeSidebar,
  setSidebarOpen,
  setSidebarWidth,
  sidebarAtom,
  toggleSidebar,
} from "./sidebarAtom";

/** What a component lists in `reads` to follow the sidebar's layout. */
export const Sidebar = UiAtom.share(sidebarAtom, { name: "Sidebar" });

const inRegistry = <A>(
  run: (args: A) => Effect.Effect<void, never, AtomRegistry.AtomRegistry>
) =>
  Effect.map(
    AtomRegistry.AtomRegistry,
    (registry) => (args: A) =>
      Effect.provideService(run(args), AtomRegistry.AtomRegistry, registry)
  );

export class ToggleSidebar extends Command.Service<ToggleSidebar>()(
  "sidebar/Toggle",
  { args: {} }
) {
  static readonly layer = this.toLayer(inRegistry(() => toggleSidebar));
}

export class ExpandSidebar extends Command.Service<ExpandSidebar>()(
  "sidebar/Expand",
  { args: {} }
) {
  static readonly layer = this.toLayer(inRegistry(() => setSidebarOpen(true)));
}

export class CloseSidebarDrawer extends Command.Service<CloseSidebarDrawer>()(
  "sidebar/CloseDrawer",
  { args: {} }
) {
  static readonly layer = this.toLayer(
    inRegistry(() => changeSidebar({ openMobile: false }))
  );
}

/** Sets the width, live while a drag goes on and kept once it ends. */
export class ResizeSidebar extends Command.Service<ResizeSidebar>()(
  "sidebar/Resize",
  { args: { width: Schema.Number, dragging: Schema.Boolean } }
) {
  static readonly layer = this.toLayer(
    inRegistry(({ width, dragging }: { width: number; dragging: boolean }) =>
      Effect.andThen(
        changeSidebar({ isResizing: dragging }),
        setSidebarWidth(width, { persist: !dragging })
      )
    )
  );
}

export const sidebarCommands = Layer.mergeAll(
  ToggleSidebar.layer,
  ExpandSidebar.layer,
  CloseSidebarDrawer.layer,
  ResizeSidebar.layer
);
