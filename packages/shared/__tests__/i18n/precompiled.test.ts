import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import compile from "icu-minify/compile";
import { _createCache, _createIntlFormatters } from "use-intl/core";
import formatSource from "use-intl/format-message";
import formatCompiled from "use-intl/format-message/format-only";
import { flattenCatalog, messageSignature } from "../../i18n/catalog";
import { htmlLang, SUPPORTED_LOCALES } from "../../i18n/locales";

// The web app's build compiles every catalog with icu-minify and formats it
// with use-intl's format-only build (apps/web/scripts/precompileMessagesPlugin.ts).
// Each message must read the same either way.

const cache = _createCache();
const formatters = _createIntlFormatters(cache);

const valuesFor = (message: string) =>
  Object.fromEntries(
    messageSignature(message).map((entry) => {
      const [kind, name] = entry.split(":") as [string, string];
      if (kind === "tag") {
        return [
          name,
          (chunks: unknown[]) => `<${name}>${chunks.join("")}</${name}>`,
        ];
      }
      if (kind === "number" || kind === "plural") {
        return [name, 2];
      }
      if (kind === "date" || kind === "time") {
        return [name, new Date(Date.UTC(2026, 0, 2))];
      }
      return [name, `[${name}]`];
    })
  );

const flat = (value: unknown): string =>
  Array.isArray(value) ? value.map(flat).join("") : String(value);

describe("precompiled messages", () => {
  for (const locale of SUPPORTED_LOCALES) {
    it.live(`${locale} reads the same compiled`, () =>
      Effect.gen(function* () {
        const { default: catalog } = yield* Effect.promise(
          () => import(`../../i18n/messages/${locale}.json`)
        );
        const options = { cache, formatters, locale: htmlLang(locale) };
        for (const [key, message] of flattenCatalog(catalog)) {
          const values = valuesFor(message);
          const expected = flat(formatSource(key, message, values, options));
          const actual = flat(
            formatCompiled(key, compile(message), values, options)
          );
          expect(`${key}: ${actual}`).toBe(`${key}: ${expected}`);
        }
      })
    );
  }
});

describe("the pseudo-locale in a compiled build", () => {
  it.live("reads the same as the pseudo-locale of the ICU text", () =>
    Effect.gen(function* () {
      const { pseudoLocalize, pseudoLocalizeCompiled } = yield* Effect.promise(
        () => import("../../i18n/pseudo")
      );
      const { default: english } = yield* Effect.promise(
        () => import("../../i18n/messages/en.json")
      );
      const options = { cache, formatters, locale: "en" };
      for (const [key, message] of flattenCatalog(english)) {
        const values = valuesFor(message);
        const expected = flat(
          formatSource(key, pseudoLocalize(message), values, options)
        );
        const actual = flat(
          formatCompiled(
            key,
            pseudoLocalizeCompiled(compile(message)) as never,
            values,
            options
          )
        );
        expect(`${key}: ${actual}`).toBe(`${key}: ${expected}`);
      }
    })
  );
});
