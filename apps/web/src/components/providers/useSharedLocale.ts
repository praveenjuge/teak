import { useAtomValue } from "@effect/atom-react";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { useCallback, useContext, useState } from "react";
import { type LocaleState, localeAtom } from "@/lib/localeAtom";

/**
 * The language a provider shows, held in `localeAtom` so Effect UI
 * components under it speak it too. Set before the first child renders.
 */
export function useSharedLocale(initial: LocaleState) {
  const registry = useContext(RegistryContext);
  useState(() => registry.set(localeAtom, initial));
  const set = useCallback(
    (next: LocaleState) => registry.set(localeAtom, next),
    [registry]
  );
  return [useAtomValue(localeAtom), set] as const;
}
