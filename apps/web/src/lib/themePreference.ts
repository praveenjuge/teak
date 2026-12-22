import { Effect, Option } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { listen, resource, runInScope } from "@/lib/scoped";
import { readNow, storedKey, Text, writeNow } from "@/lib/storage";
import {
  applyTheme,
  DARK_SCHEME_QUERY,
  parseThemePreference,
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

export const readThemePreference = (): ThemePreference =>
  chosen ?? Option.getOrElse(storedPreference(), () => "system");

export const systemPrefersDark = () =>
  window.matchMedia(DARK_SCHEME_QUERY).matches;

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
    applyTheme(resolveTheme(readThemePreference(), systemPrefersDark()))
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

let stopListening: (() => void) | undefined;

export function subscribeToTheme(listener: () => void) {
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
  writeNow(storedTheme, preference);
  withoutTransitions(() =>
    applyTheme(resolveTheme(preference, systemPrefersDark()))
  );
  notify();
}

/**
 * Keeps the page in step with the system's color scheme, and with a choice
 * made in another tab, while the Scope is open.
 */
export const followTheme = resource(() => subscribeToTheme(() => undefined));

/**
 * The picked theme for Effect UI. The browser reads its own choice while the
 * server's HTML says "system", so a view shows this only once it is live.
 */
export const themeAtom = Atom.readable((get): ThemePreference => {
  if (typeof window === "undefined") {
    return "system";
  }
  get.addFinalizer(subscribeToTheme(() => get.setSelf(readThemePreference())));
  return readThemePreference();
});
