import { Effect, Option } from "effect";
import { useCallback, useSyncExternalStore } from "react";
import { listen, runInScope } from "@/lib/scoped";
import { readNow, storedKey, Text, writeNow } from "@/lib/storage";
import {
  applyTheme,
  DARK_SCHEME_QUERY,
  parseThemePreference,
  type ResolvedTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
  type ThemePreference,
} from "@/lib/theme";

const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) {
    listener();
  }
};

// The choice made in this page, kept even when storage refuses to save it
// (some privacy settings block localStorage). Unset, the saved one applies.
let chosen: ThemePreference | undefined;

const storedTheme = storedKey("local", THEME_STORAGE_KEY, Text);

// What storage holds, "system" when it holds nothing usable or can't be read.
const storedPreference = (): Option.Option<ThemePreference> =>
  Option.map(readNow(storedTheme), parseThemePreference);

const readPreference = (): ThemePreference =>
  chosen ?? Option.getOrElse(storedPreference(), () => "system");

const systemPrefersDark = () => window.matchMedia(DARK_SCHEME_QUERY).matches;

// Turns transitions off for one frame so a theme change doesn't animate
// every color on the page.
function withoutTransitions(change: () => void) {
  const style = document.createElement("style");
  style.textContent = "*,*::before,*::after{transition:none!important}";
  document.head.append(style);
  change();
  window.getComputedStyle(document.body);
  requestAnimationFrame(() => style.remove());
}

const syncDocument = () =>
  withoutTransitions(() =>
    applyTheme(resolveTheme(readPreference(), systemPrefersDark()))
  );

const themeChanges = Effect.suspend(() => {
  const onSystemChange = () => {
    syncDocument();
    notify();
  };
  return Effect.all([
    listen(window.matchMedia(DARK_SCHEME_QUERY), "change", onSystemChange),
    listen(window, "storage", (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) {
        return;
      }
      // What storage holds now, not the event's value: events can arrive
      // after a newer choice. Storage that can't be read keeps this page's.
      chosen = Option.getOrElse(storedPreference(), () => chosen);
      onSystemChange();
    }),
  ]);
});

// One set of listeners for every component that reads the theme: the
// system's color scheme, and a choice made in another tab. They come off
// when the last reader goes, whichever one it is.
let stopListening: (() => void) | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  stopListening ??= runInScope(themeChanges);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopListening?.();
      stopListening = undefined;
    }
  };
}

export function setThemePreference(preference: ThemePreference) {
  chosen = preference;
  // Storage can be refused; `chosen` keeps the theme for this page.
  writeNow(storedTheme, preference);
  withoutTransitions(() =>
    applyTheme(resolveTheme(preference, systemPrefersDark()))
  );
  notify();
}

export interface Theme {
  /** What the page shows; unknown while the server renders. */
  resolvedTheme: ResolvedTheme | undefined;
  setTheme: (preference: ThemePreference) => void;
  /** What the system uses; unknown while the server renders. */
  systemTheme: ResolvedTheme | undefined;
  /** What the person picked. */
  theme: ThemePreference;
}

/**
 * The color theme. The server renders "system" and the browser reads the
 * saved choice once it hydrates; the document's head script has already
 * applied it before the first paint.
 */
export function useTheme(): Theme {
  const theme = useSyncExternalStore(
    subscribe,
    readPreference,
    () => "system" as const
  );
  const systemDark = useSyncExternalStore(
    subscribe,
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
