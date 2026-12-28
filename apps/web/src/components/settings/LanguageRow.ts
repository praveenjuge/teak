import {
  LOCALE_NAMES,
  type Locale,
  SUPPORTED_LOCALES,
} from "@teak/shared/i18n";
import { Result, Schema } from "effect";
import { makeSettingsSelect } from "./SettingsSelect";

/**
 * Each language's name in the UI's language, shown after its own name
 * ("Deutsch" with "German" in English, "English" with "Englisch" in German).
 * Left out where it would repeat the language's own name.
 */
export function languageSecondaryNames(
  uiLocale: string
): Record<Locale, string | null> {
  const names = Result.getOrNull(
    Result.try(
      () =>
        new Intl.DisplayNames([uiLocale], {
          type: "language",
          languageDisplay: "standard",
        })
    )
  );
  return Object.fromEntries(
    SUPPORTED_LOCALES.map((option) => {
      let name = Result.getOrUndefined(Result.try(() => names?.of(option)));
      // Without Intl.DisplayNames, English is the one name that can't be
      // wrong for an English UI; other UIs show the native name alone.
      if (!name || name === option) {
        name = uiLocale === "en" ? LOCALE_NAMES[option].english : undefined;
      }
      const shown =
        name &&
        name.toLocaleLowerCase(uiLocale) !==
          LOCALE_NAMES[option].native.toLocaleLowerCase(uiLocale)
          ? name
          : null;
      return [option, shown];
    })
  ) as Record<Locale, string | null>;
}

export const Language = Schema.Literals(SUPPORTED_LOCALES);

export const { component: LanguageRow, props: LanguageProps } =
  makeSettingsSelect("LanguageRow", SUPPORTED_LOCALES);
export const languageItems = SUPPORTED_LOCALES.map((value) => ({
  value,
  label: LOCALE_NAMES[value].native,
}));
