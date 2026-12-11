import {
  _createCache,
  _createIntlFormatters,
  createTranslator,
  type IntlError,
  IntlErrorCode,
  type NamespaceKeys,
  type NestedKeyOf,
} from "use-intl/core";
import { htmlLang, type UiLocale } from "./locales";
import {
  englishMessages,
  type Messages,
  type PartialMessages,
} from "./messages";

export type TeakNamespace = NamespaceKeys<Messages, NestedKeyOf<Messages>>;

interface Catalog {
  [key: string]: string | Catalog;
}

const fillFrom = (fallback: Catalog, catalog: Catalog): Catalog =>
  Object.fromEntries(
    Object.entries(fallback).map(([key, value]) => {
      const own = catalog[key];
      if (typeof value === "string") {
        return [key, typeof own === "string" ? own : value];
      }
      return [key, fillFrom(value, own && typeof own === "object" ? own : {})];
    })
  );

export const withEnglishFallback = (
  messages: PartialMessages | Messages
): Messages =>
  messages === englishMessages
    ? englishMessages
    : (fillFrom(englishMessages, messages as Catalog) as Messages);

const reportError = (error: IntlError) => {
  // Dates and numbers are formatted with Intl directly, never through
  // messages, so the missing time zone warning doesn't apply.
  if (error.code === IntlErrorCode.ENVIRONMENT_FALLBACK) {
    return;
  }
  if (process.env.NODE_ENV !== "production") {
    console.error(error);
  }
};

// One cache for every translator. Left to itself, use-intl gives each
// translator its own, and every component makes one as it mounts, so each
// page switch parsed every message with values and built every Intl
// formatter again for each card on it. Entries are keyed by the message
// text, locale and formats, never the values, so sharing them is safe.
const sharedCache = _createCache();
const sharedFormatters = _createIntlFormatters(sharedCache);

export const createTeakTranslator = <const N extends TeakNamespace = never>(
  locale: UiLocale,
  messages: Messages,
  namespace?: N
) =>
  createTranslator<Messages, N>({
    _cache: sharedCache,
    _formatters: sharedFormatters,
    locale: htmlLang(locale),
    messages,
    namespace,
    onError: reportError,
  });

export type TeakTranslator<N extends TeakNamespace = never> = ReturnType<
  typeof createTeakTranslator<N>
>;
