import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Context } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useContext, useState } from "react";
import { StoreService } from "@/lib/appStore/ui";
import { AppStoreContext } from "./appStoreReact";

/**
 * What an Effect UI view under React runs with. A view with no store above
 * it (an error page) runs no command that asks for one.
 */
export function useAppServices() {
  const registry = useContext(RegistryContext);
  const store = useContext(AppStoreContext);
  const [services] = useState(() =>
    Context.make(AtomRegistry.AtomRegistry, registry).pipe(
      Context.merge(
        store
          ? Context.make(StoreService, store)
          : (Context.empty() as Context.Context<StoreService>)
      )
    )
  );
  return services;
}
