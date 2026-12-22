import { useCallback, useSyncExternalStore } from "react";
import {
  type ResolvedTheme,
  resolveTheme,
  type ThemePreference,
} from "@/lib/theme";
import {
  readThemePreference,
  setThemePreference,
  subscribeToTheme,
  systemPrefersDark,
} from "@/lib/themePreference";

export interface Theme {
  resolvedTheme: ResolvedTheme | undefined;
  setTheme: (preference: ThemePreference) => void;
  systemTheme: ResolvedTheme | undefined;
  theme: ThemePreference;
}

/**
 * The color theme. The server renders "system" and the browser reads the
 * saved choice once it hydrates; the document's head script has already
 * applied it before the first paint.
 */
export function useTheme(): Theme {
  const theme = useSyncExternalStore(
    subscribeToTheme,
    readThemePreference,
    () => "system" as const
  );
  const systemDark = useSyncExternalStore(
    subscribeToTheme,
    systemPrefersDark,
    () => undefined
  );
  const setTheme = useCallback(setThemePreference, []);
  const systemTheme =
    systemDark === undefined ? undefined : resolveTheme("system", systemDark);
  return {
    theme,
    resolvedTheme:
      systemDark === undefined ? undefined : resolveTheme(theme, systemDark),
    systemTheme,
    setTheme,
  };
}
