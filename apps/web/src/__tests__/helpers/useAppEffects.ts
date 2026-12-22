import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type * as Scope from "effect/Scope";
import { type DependencyList, useCallback } from "react";
import type { AppStore } from "@/lib/appStore/store";
import { type AppServices, StoreService } from "@/lib/appStore/ui";
import { fire } from "@/lib/scoped";
import { useAppStore } from "./appStoreReact";
import { useScoped } from "./scopedHooks";

const provided = <A, E, R>(
  store: AppStore,
  effect: Effect.Effect<A, E, R | AppServices>
) =>
  effect.pipe(
    Effect.provideService(AtomRegistry.AtomRegistry, store.registry),
    Effect.provideService(StoreService, store)
  );

/** `useScoped` for an Effect that uses the app's Atoms and store. */
export function useAppScoped(
  make: () => Effect.Effect<unknown, never, AppServices | Scope.Scope>,
  deps: DependencyList
) {
  const store = useAppStore();
  // biome-ignore lint/correctness/useExhaustiveDependencies: deps are the caller's.
  useScoped(() => provided(store, make()), [store, ...deps]);
}

/** `fire` for an Effect that uses the app's Atoms and store. */
export function useAppFire() {
  const store = useAppStore();
  return useCallback(
    <A, E>(effect: Effect.Effect<A, E, AppServices>) =>
      fire(provided(store, effect)),
    [store]
  );
}
