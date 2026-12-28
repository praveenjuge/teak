import {
  createTeakTranslator,
  intlLocale,
  type TeakNamespace,
  type TeakTranslator,
  type UiLocale,
  withEnglishFallback,
} from "@teak/shared/i18n";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as UiAtom from "effect/ui/UiAtom";
import { type LocaleState, localeAtom } from "./localeAtom";

/** Every namespace but the other apps', which the web build leaves out. */
type WebNamespace = Exclude<
  TeakNamespace,
  "extension" | `extension.${string}` | "mcpApp" | `mcpApp.${string}`
>;

export interface Translations {
  /** For `Intl`: undefined in English, so dates follow the browser. */
  readonly intl: string | undefined;
  readonly locale: UiLocale;
  /** One namespace's messages: `h.reads.i18n.t("folders.picker")("title")`. */
  readonly t: <const N extends WebNamespace>(namespace: N) => TeakTranslator<N>;
}

export const makeTranslations = ({
  locale,
  messages,
}: LocaleState): Translations => {
  const all = withEnglishFallback(messages);
  const made = new Map<string, unknown>();
  return {
    locale,
    intl: intlLocale(locale),
    t: <const N extends WebNamespace>(namespace: N) => {
      const translator =
        made.get(namespace) ?? createTeakTranslator(locale, all, namespace);
      made.set(namespace, translator);
      return translator as TeakTranslator<N>;
    },
  };
};

export const translationsAtom = Atom.make((get) =>
  makeTranslations(get(localeAtom))
).pipe(Atom.keepAlive);

/** The language now, for the words a Command shows itself. */
export const currentTranslations = Effect.map(
  AtomRegistry.AtomRegistry,
  (registry) => () => registry.get(translationsAtom)
);

/** What a component lists in `reads` to show text in the app's language. */
export const I18n = UiAtom.share(translationsAtom, { name: "I18n" });
