import { useAtomValue } from "@effect/atom-react";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useContext } from "react";
import { EffectView } from "@/components/ui/EffectView";
import { onDemand } from "@/lib/lazyWithPreload";
import { libraryShortcuts } from "@/lib/libraryShortcuts";
import { locationAtom } from "@/lib/routerAtom";
import { overlayClosed } from "@/lib/runAppCommand";
import { fire, useScoped, whenIdle } from "@/lib/scoped";
import { closeOverlay, shortcutOverlaysAtom } from "@/lib/shortcutOverlays";
import { ShortcutsDialog } from "./ShortcutsDialog";

const CommandPalette = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("../command-palette/CommandPalette")),
    (module) => module.CommandPalette
  )
);

/** The app's keys, the command palette and the list of shortcuts. */
export function LibraryShortcuts() {
  const registry = useContext(RegistryContext);
  const { pathname } = useAtomValue(locationAtom);
  const { open } = useAtomValue(shortcutOverlaysAtom);
  const run = (
    effect: Effect.Effect<unknown, never, AtomRegistry.AtomRegistry>
  ) => fire(Effect.provideService(effect, AtomRegistry.AtomRegistry, registry));

  useScoped(
    () =>
      Effect.andThen(
        Effect.provideService(
          libraryShortcuts,
          AtomRegistry.AtomRegistry,
          registry
        ),
        whenIdle(Effect.tryPromise(() => CommandPalette.preload()))
      ),
    [registry]
  );

  return (
    <>
      <CommandPalette
        onClose={() => run(closeOverlay())}
        onClosed={() => run(overlayClosed)}
        onSelect={(command) => {
          // A second Enter while it closes picks nothing more.
          if (registry.get(shortcutOverlaysAtom).open === "palette") {
            run(closeOverlay(command));
          }
        }}
        open={open === "palette"}
        pathname={pathname}
      />
      <EffectView component={ShortcutsDialog} props={{}} />
    </>
  );
}
