import { Context, Effect, Layer, Result, Schema } from "effect";
import {
  createTranslator,
  type IntlError,
  type MessageKeys,
  type NestedKeyOf,
  type TranslationValues,
} from "use-intl/core";
import { messageSignature } from "./catalog";
import { htmlLang, type UiLocale } from "./locales";
import { type Messages, messagesFor } from "./messages";
import { withEnglishFallback } from "./translator";

// Translation for Effect code: a `Translator` service formats a catalog's ICU
// messages in one language, so code outside React (the CLI, Workers) asks
// for text with `yield* translate(...)` and a layer picks the language.
// React keeps use-intl's own hooks; both format the same catalogs.

interface Catalog {
  readonly [key: string]: string | Catalog;
}

/** A leaf key of a catalog, dotted: `common.save`. */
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

/** A translator over one catalog, already filled in from English. */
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

/** The app catalog's translator (`messages/<locale>.json`). */
export class Translator extends Context.Service<
  Translator,
  TranslatorShape<Messages>
>()("@teak/i18n/Translator") {
  /** The app catalog in one language, English filling any gaps. */
  static readonly layer = (locale: UiLocale): Layer.Layer<Translator> =>
    Layer.effect(
      Translator,
      messagesFor(locale).pipe(
        Effect.map((messages) =>
          makeTranslator(locale, withEnglishFallback(messages))
        )
      )
    );
}

/** One app message in the current language. */
export const translate = (
  key: MessageKey<Messages>,
  values?: TranslationValues
): Effect.Effect<string, never, Translator> =>
  Translator.use(({ t }) => Effect.succeed(t(key, values)));

// Catalog checks. A language's catalog decodes against English's shape: the
// same keys, no others, and each message valid ICU with English's
// placeholders, plurals, selects and tags (plural categories may differ).

/** What a message keeps from English, or why it isn't valid ICU. */
const signatureOf = (message: string) =>
  Result.try({
    try: () => messageSignature(message).join(", ") || "no arguments",
    catch: (error) => `not valid ICU: ${(error as Error).message}`,
  });

const sameSignature = (english: string) => {
  const expected = Result.getOrElse(signatureOf(english), (error) => error);
  return Schema.String.check(
    Schema.makeFilter((message: string) =>
      Result.match(signatureOf(message), {
        onFailure: (error) => error,
        onSuccess: (actual) =>
          actual === expected || `expected ${expected}; got ${actual}`,
      })
    )
  );
};

/**
 * The Schema a translation of `english` must fit. Decode with
 * `onExcessProperty: "error"` and `errors: "all"` to list every fault.
 */
export const catalogSchema = (english: Catalog): Schema.Codec<unknown> =>
  Schema.Struct(
    Object.fromEntries(
      Object.entries(english).map(([key, value]) => [
        key,
        typeof value === "string" ? sameSignature(value) : catalogSchema(value),
      ])
    )
  ) as unknown as Schema.Codec<unknown>;
