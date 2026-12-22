import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { createContext, type ReactNode, useContext } from "react";
import type { AppStore } from "@/lib/appStore/store";

export const AppStoreContext = createContext<AppStore | null>(null);

/** Gives a test's views the app's store, as the page's root does. */
export function AppStoreProvider({
  children,
  store,
}: {
  children: ReactNode;
  store: AppStore;
}) {
  return (
    <AppStoreContext.Provider value={store}>
      <RegistryContext.Provider value={store.registry}>
        {children}
      </RegistryContext.Provider>
    </AppStoreContext.Provider>
  );
}

export function useAppStore(): AppStore {
  const store = useContext(AppStoreContext);
  if (!store) {
    throw new Error("useAppStore needs an AppStoreProvider above it");
  }
  return store;
}
