import { describe, expect, test } from "bun:test";
import compile from "icu-minify/compile";
import { _createCache, _createIntlFormatters } from "use-intl/core";
import formatSource from "use-intl/format-message";
import formatCompiled from "use-intl/format-message/format-only";
import { flattenCatalog, messageSignature } from "../catalog";
import { htmlLang, SUPPORTED_LOCALES } from "../locales";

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
    test(`${locale} reads the same compiled`, async () => {
      const { default: catalog } = await import(
        `../../messages/${locale}.json`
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
    });
  }
});

describe("the pseudo-locale in a compiled build", () => {
  test("pseudo-localizes the ICU text and compiles the result", async () => {
    const { pseudoMessagesFor } = await import("../pseudo");
    const { Effect } = await import("effect");
    const { default: english } = await import("../../messages/en.json");
    const compileAll = (catalog: object): object =>
      Object.fromEntries(
        Object.entries(catalog).map(([key, value]) => [
          key,
          typeof value === "string" ? compile(value) : compileAll(value),
        ])
      );
    const pseudo = (await Effect.runPromise(
      pseudoMessagesFor(compileAll(english))
    )) as Record<string, Record<string, unknown>>;
    const sample = Object.values(pseudo).flatMap((group) =>
      Object.values(group)
    );
    expect(sample.some(Array.isArray)).toBe(true);
    expect(JSON.stringify(pseudo)).toContain("~");
  });
});
