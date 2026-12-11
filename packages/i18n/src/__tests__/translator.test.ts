import { describe, expect, test } from "bun:test";
import {
  createTeakTranslator,
  englishMessages,
  intlLocale,
  loadMessages,
  resolveUiLocale,
  withEnglishFallback,
} from "../index";

describe("locales", () => {
  test("unknown values fall back to English; the pseudo-locale needs opting in", () => {
    expect(resolveUiLocale("de")).toBe("de");
    expect(resolveUiLocale("xx")).toBe("en");
    expect(resolveUiLocale(undefined)).toBe("en");
    expect(resolveUiLocale("en-XA")).toBe("en");
    expect(resolveUiLocale("en-XA", { allowPseudo: true })).toBe("en-XA");
  });

  test("English formats with the locale the caller used before", () => {
    expect(intlLocale("en", "en-US")).toBe("en-US");
    expect(intlLocale("en")).toBeUndefined();
    expect(intlLocale("en-XA", "en-US")).toBe("en-US");
    expect(intlLocale("de", "en-US")).toBe("de");
  });
});

describe("translator", () => {
  test("a language's missing key shows English", () => {
    const messages = withEnglishFallback({ common: { save: "Speichern" } });
    const t = createTeakTranslator("de", messages, "common");
    expect(t("save")).toBe("Speichern");
    expect(t("cancel")).toBe(englishMessages.common.cancel);
  });

  test("translators share parsed messages without mixing up languages", () => {
    // The same message text in two languages, formatted by translators made
    // one after the other, as two components mounting would.
    const messages = withEnglishFallback({
      common: { save: "{count, number} saved" },
    });
    const english = createTeakTranslator("en", messages, "common");
    const german = createTeakTranslator("de", messages, "common");
    const values = { count: 1234.5 } as never;
    expect(english("save", values)).toBe("1,234.5 saved");
    expect(german("save", values)).toBe("1.234,5 saved");
    expect(createTeakTranslator("en", messages, "common")("save", values)).toBe(
      "1,234.5 saved"
    );
  });
});

describe("pseudo-locale", () => {
  test("the pseudo catalog keeps every key", async () => {
    const pseudo = await loadMessages("en-XA");
    expect(Object.keys(pseudo)).toEqual(Object.keys(englishMessages));
    expect(pseudo.common?.save).toMatch(/^\[Šávé ~+\]$/);
  });
});
