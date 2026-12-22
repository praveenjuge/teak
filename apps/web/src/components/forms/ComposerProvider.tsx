import { type ReactNode, useMemo } from "react";
import { useAppFire, useAppScoped } from "@/lib/appStore/useAppEffects";
import { addSharedText, requestFocus, runComposer } from "./composerState";

/** Keeps the composer's state while the signed-in app is open. */
export function ComposerProvider({ children }: { children: ReactNode }) {
  useAppScoped(() => runComposer, []);
  return children;
}

/** What a page asks of the composer. */
export function useComposerRequests() {
  const fire = useAppFire();
  return useMemo(
    () => ({
      addSharedText: (text: string) => fire(addSharedText(text)),
      requestFocus: () => fire(requestFocus),
    }),
    [fire]
  );
}
