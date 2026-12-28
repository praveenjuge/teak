import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Exit, Schema } from "effect";
import {
  flattenCatalog,
  messageSignature,
} from "../../packages/shared/i18n/catalog";
import { catalogSchema } from "../../packages/shared/i18n/effect";
import { SUPPORTED_LOCALES } from "../../packages/shared/i18n/locales";
import {
  parseNativeMessage,
  SHARED_WEB_NAMESPACES,
} from "../../packages/shared/i18n/native";
import { pseudoLocalize } from "../../packages/shared/i18n/pseudo";

const MESSAGES_DIR = join(
  import.meta.dir,
  "../../packages/shared/i18n/messages"
);
const NATIVE_DIR = join(MESSAGES_DIR, "native");
const CLI_DIR = join(MESSAGES_DIR, "cli");

const readCatalog = (dir: string, file: string) =>
  flattenCatalog(JSON.parse(readFileSync(join(dir, file), "utf8")));

const translations = SUPPORTED_LOCALES.filter((locale) => locale !== "en");

for (const [name, dir] of [
  ["web", MESSAGES_DIR],
  ["native", NATIVE_DIR],
  ["cli", CLI_DIR],
] as const) {
  const english = readCatalog(dir, "en.json");
  const readLocale = (locale: string) => readCatalog(dir, `${locale}.json`);
  const readRaw = (locale: string): unknown =>
    JSON.parse(readFileSync(join(dir, `${locale}.json`), "utf8"));
  const englishSchema = catalogSchema(
    readRaw("en") as Parameters<typeof catalogSchema>[0]
  );

  describe(`${name} i18n catalogs`, () => {
    test("there is one catalog per supported language and no others", () => {
      const files = readdirSync(dir)
        .filter((file) => file.endsWith(".json"))
        .sort();
      expect(files).toEqual(
        SUPPORTED_LOCALES.map((locale) => `${locale}.json`).sort()
      );
    });

    test("English is valid ICU", () => {
      const invalid = [...english].flatMap(([key, message]) => {
        try {
          messageSignature(message);
          return [];
        } catch (error) {
          return [`${key}: ${(error as Error).message}`];
        }
      });
      expect(invalid).toEqual([]);
    });

    test("every catalog writes an ellipsis as …, not three dots", () => {
      const dotted = SUPPORTED_LOCALES.flatMap((locale) =>
        [...readLocale(locale)]
          .filter(([, message]) => message.includes("..."))
          .map(([key]) => `${locale}: ${key}`)
      );
      expect(dotted).toEqual([]);
    });

    for (const locale of translations) {
      describe(locale, () => {
        const catalog = readLocale(locale);

        test("fits English's Schema: its keys, valid ICU, its placeholders, plurals and tags", () => {
          const exit = Schema.decodeUnknownExit(englishSchema)(
            readRaw(locale),
            { errors: "all", onExcessProperty: "error" }
          );
          expect(Exit.isSuccess(exit) ? "" : String(exit)).toBe("");
        });

        test("translates rather than copying English", () => {
          const copied = [...catalog].filter(
            ([key, message]) =>
              message.length > 12 && message === english.get(key)
          );
          expect(copied.length).toBeLessThan(english.size * 0.1);
        });
      });
    }
  });
}

describe("native text", () => {
  const web = readCatalog(MESSAGES_DIR, "en.json");
  const shared = (key: string) =>
    SHARED_WEB_NAMESPACES.some((namespace) => key.startsWith(`${namespace}.`));

  test("the native catalogs hold only the native, apple and android namespaces", () => {
    const english = readCatalog(NATIVE_DIR, "en.json");
    const outside = [...english.keys()].filter(
      (key) => !/^(native|apple|android)\./.test(key)
    );
    expect(outside).toEqual([]);
  });

  test("every shared web namespace exists", () => {
    const missing = SHARED_WEB_NAMESPACES.filter(
      (namespace) =>
        ![...web.keys()].some((key) => key.startsWith(`${namespace}.`))
    );
    expect(missing).toEqual([]);
  });

  // Apple's string catalogs and Android's resources have no select or rich
  // text, and Android plurals take one count per message.
  for (const locale of SUPPORTED_LOCALES) {
    test(`${locale} uses only placeholders and one plural`, () => {
      const messages = [
        ...readCatalog(NATIVE_DIR, `${locale}.json`),
        ...[...readCatalog(MESSAGES_DIR, `${locale}.json`)].filter(([key]) =>
          shared(key)
        ),
      ];
      const unsupported = messages.flatMap(([key, message]) => {
        try {
          parseNativeMessage(message);
          return [];
        } catch (error) {
          return [`${key}: ${(error as Error).message}`];
        }
      });
      expect(unsupported).toEqual([]);
    });
  }
});

describe("pseudo-locale", () => {
  test("accents, pads and brackets text while keeping ICU working", () => {
    expect(pseudoLocalize("Save")).toBe("[Šávé ~~]");
    expect(
      pseudoLocalize("{count, plural, one {# card} other {# cards}}")
    ).toBe("[{count,plural,one{# çáŕð} other{# çáŕðš}} ~~]");
    expect(pseudoLocalize("Read the <link>docs</link>")).toBe(
      "[Réáð ţĥé <link>ðöçš</link> ~~~~~]"
    );
  });

  test("every English message survives pseudo-localization", () => {
    const english = readCatalog(MESSAGES_DIR, "en.json");
    const changed = [...english].filter(
      ([, message]) =>
        !Bun.deepEquals(
          messageSignature(pseudoLocalize(message)),
          messageSignature(message)
        )
    );
    expect(changed).toEqual([]);
  });
});
