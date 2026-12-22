import { Effect, FiberSet, Option } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { listen } from "@/lib/scoped";
import { readNow, storedKey, Text } from "@/lib/storage";
import {
  applyTheme,
  DARK_SCHEME_QUERY,
  parseThemePreference,
  resolveTheme,
  THEME_STORAGE_KEY,
  type ThemePreference,
} from "@/lib/theme";

const storedTheme = storedKey("local", THEME_STORAGE_KEY, Text);

// What storage holds, "system" when it holds nothing usable or can't be read.
const storedPreference = (): Option.Option<ThemePreference> =>
  Option.map(readNow(storedTheme), parseThemePreference);

/**
 * The choice made in this page, kept even when storage refuses to save it
 * (some privacy settings block localStorage). Unset, the saved one applies.
 */
const chosenAtom = Atom.make<ThemePreference | undefined>(undefined).pipe(
  Atom.keepAlive
);

/**
 * The picked theme. The browser reads its own choice while the server's HTML
 * says "system", so a view shows this only once it is live.
 */
export const themeAtom = Atom.make((get): ThemePreference => {
  if (typeof window === "undefined") {
    return "system";
  }
  return (
    get(chosenAtom) ?? Option.getOrElse(storedPreference(), () => "system")
  );
});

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

const showTheme = Effect.map(Atom.get(themeAtom), (preference) =>
  withoutTransitions(() =>
    applyTheme(resolveTheme(preference, systemPrefersDark()))
  )
);

export const setThemePreference = Effect.fnUntraced(function* (
  preference: ThemePreference
) {
  yield* Atom.set(chosenAtom, preference);
  yield* Effect.ignore(storedTheme.write(preference));
  yield* showTheme;
});

/**
 * Keeps the page in step with the system's color scheme, and with a choice
 * made in another tab, while the Scope is open.
 */
export const followTheme = Effect.gen(function* () {
  const registry = yield* AtomRegistry.AtomRegistry;
  const run = yield* FiberSet.makeRuntime<AtomRegistry.AtomRegistry>();
  yield* listen(window.matchMedia(DARK_SCHEME_QUERY), "change", () => {
    run(showTheme);
  });
  yield* listen(window, "storage", (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY) {
      return;
    }
    // What storage holds now, not the event's value: events can arrive
    // after a newer choice. Storage that can't be read keeps this page's.
    const saved = storedPreference();
    if (Option.isSome(saved)) {
      registry.set(chosenAtom, saved.value);
    }
    run(showTheme);
  });
});
