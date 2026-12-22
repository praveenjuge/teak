import { useMemo } from "react";
import { useAppStore } from "@/lib/appStore";
import { makeCardRunner } from "@/lib/cardRunner";
import { translationsAtom } from "@/lib/i18n";
import { usePinnedCards } from "./usePinnedCards";

/** The card runner for React, which keeps the pins it restores up to date. */
export function useCardActions() {
  const store = useAppStore();
  usePinnedCards();
  return useMemo(
    () => makeCardRunner(store, () => store.registry.get(translationsAtom)),
    [store]
  );
}
