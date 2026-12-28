import {
  englishMessages,
  type PartialMessages,
  type UiLocale,
} from "@teak/shared/i18n";
import * as Atom from "effect/reactivity/Atom";

export interface LocaleState {
  readonly locale: UiLocale;
  readonly messages: PartialMessages;
}

/**
 * The app's language, set by the locale providers. Apart from `i18n.ts`, so
 * the first load doesn't carry Effect UI for it.
 */
export const localeAtom = Atom.make<LocaleState>({
  locale: "en",
  messages: englishMessages,
}).pipe(Atom.keepAlive);
