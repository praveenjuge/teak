import {
  createTranslator,
  type IntlError,
  type MessageKeys,
  type NestedKeyOf,
  type TranslationValues,
} from "use-intl/core";
import { htmlLang, type UiLocale } from "./locales";

export interface Catalog {
  readonly [key: string]: string | Catalog;
}

export type MessageKey<M> = MessageKeys<M, NestedKeyOf<M>>;

export interface TranslatorShape<M> {
  readonly locale: UiLocale;
  /** One message, with its ICU placeholders filled. */
  readonly t: (key: MessageKey<M>, values?: TranslationValues) => string;
}

/**
 * Formatting never logs: a missing key shows the key, and the catalog tests
 * (`catalogSchema`) catch it before release.
 */
const quiet = (_error: IntlError): void => undefined;

export const makeTranslator = <M extends Catalog>(
  locale: UiLocale,
  messages: M
): TranslatorShape<M> => {
  const t = createTranslator({
    locale: htmlLang(locale),
    messages: messages as never,
    onError: quiet,
  }) as unknown as (key: string, values?: TranslationValues) => string;
  return { locale, t: (key, values) => t(key as string, values) };
};

export const withFallback = <M extends Catalog>(
  english: M,
  catalog: unknown
): M =>
  Object.fromEntries(
    Object.entries(english).map(([key, value]) => {
      const own =
        catalog && typeof catalog === "object"
          ? (catalog as Record<string, unknown>)[key]
          : undefined;
      if (typeof value === "string") {
        return [key, typeof own === "string" ? own : value];
      }
      return [key, withFallback(value, own)];
    })
  ) as M;
