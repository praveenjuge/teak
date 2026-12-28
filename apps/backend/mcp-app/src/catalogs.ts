import { DEFAULT_LOCALE, type Locale } from "@teak/shared/i18n/locales";
import type { AppMessages } from "./i18n";

const catalogs = import.meta.glob<AppMessages>(
  "../../../../packages/shared/i18n/messages/*.json",
  { eager: true, import: "default" }
);

const catalogOf = (locale: Locale) =>
  catalogs[`../../../../packages/shared/i18n/messages/${locale}.json`];

/** The view's messages in `locale`, with English where one is missing. */
export const loadAppMessages = (locale: Locale): AppMessages => {
  const english = catalogOf(DEFAULT_LOCALE);
  const own = catalogOf(locale);
  return {
    cards: {
      types: { ...english?.cards.types, ...own?.cards.types },
    } as AppMessages["cards"],
    mcpApp: { ...english?.mcpApp, ...own?.mcpApp } as AppMessages["mcpApp"],
  };
};
