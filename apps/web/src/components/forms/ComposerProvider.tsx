import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type ReactNode, useMemo } from "react";
import { useAppStore } from "@/lib/appStore";
import { StoreService } from "@/lib/appStore/ui";
import { fire, useScoped } from "@/lib/scoped";
import { addSharedText, requestFocus, runComposer } from "./composerState";

/** Keeps the composer's state while the signed-in app is open. */
export function ComposerProvider({ children }: { children: ReactNode }) {
  const store = useAppStore();
  useScoped(
    () =>
      runComposer.pipe(
        Effect.provideService(AtomRegistry.AtomRegistry, store.registry),
        Effect.provideService(StoreService, store)
      ),
    [store]
  );
  return children;
}

/** What a page asks of the composer. */
export function useComposerRequests() {
  const { registry } = useAppStore();
  return useMemo(() => {
    const run = (
      request: Effect.Effect<void, never, AtomRegistry.AtomRegistry>
    ) =>
      fire(Effect.provideService(request, AtomRegistry.AtomRegistry, registry));
    return {
      addSharedText: (text: string) => run(addSharedText(text)),
      requestFocus: () => run(requestFocus),
    };
  }, [registry]);
}
