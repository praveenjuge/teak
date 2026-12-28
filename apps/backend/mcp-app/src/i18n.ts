import { makeTranslator } from "@teak/shared/i18n/format";
import {
  DEFAULT_LOCALE,
  isSupportedLocale,
  type Locale,
  SUPPORTED_LOCALES,
} from "@teak/shared/i18n/locales";
import * as Schema from "effect/Schema";
import type en from "../../../../packages/shared/i18n/messages/en.json";

export type AppMessages = Pick<typeof en, "mcpApp"> & {
  cards: Pick<(typeof en)["cards"], "types">;
};

export const LocaleSchema = Schema.Literals(SUPPORTED_LOCALES);

/** Teak's own catalogs, bundled with the view, so only their shape is checked. */
export const MessagesSchema = Schema.declare(
  (value: unknown): value is AppMessages =>
    typeof value === "object" &&
    value !== null &&
    "cards" in value &&
    "mcpApp" in value
);

export const resolveAppLocale = (hostLocale: string | undefined): Locale => {
  if (!hostLocale) {
    return DEFAULT_LOCALE;
  }
  if (isSupportedLocale(hostLocale)) {
    return hostLocale;
  }
  const [language, ...rest] = hostLocale.split(/[-_]/u);
  const lower = language?.toLowerCase();
  if (lower === "pt") {
    return "pt-BR";
  }
  if (lower === "zh") {
    const traditional = rest.some((part) =>
      ["hant", "tw", "hk", "mo"].includes(part.toLowerCase())
    );
    return traditional ? DEFAULT_LOCALE : "zh-Hans";
  }
  return isSupportedLocale(lower) ? lower : DEFAULT_LOCALE;
};

export const createAppTranslator = (locale: Locale, messages: AppMessages) =>
  makeTranslator(locale, messages).t;

export type AppTranslator = ReturnType<typeof createAppTranslator>;
