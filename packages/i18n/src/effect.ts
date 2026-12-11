import { Context, Effect, Layer, Result, Schema } from "effect";
import type { TranslationValues } from "use-intl/core";
import { messageSignature } from "./catalog";
import {
  type Catalog,
  type MessageKey,
  makeTranslator,
  type TranslatorShape,
} from "./format";
import type { UiLocale } from "./locales";
import { type Messages, messagesFor } from "./messages";
import { withEnglishFallback } from "./translator";

// Translation for Effect code: a `Translator` service formats a catalog's ICU
// messages in one language, so code outside React (the CLI, Workers) asks
// for text with `yield* translate(...)` and a layer picks the language.
// React keeps use-intl's own hooks; both format the same catalogs.

export {
  type Catalog,
  type MessageKey,
  makeTranslator,
  type TranslatorShape,
  withFallback,
} from "./format";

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
