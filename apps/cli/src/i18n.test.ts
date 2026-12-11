import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cliLocale, cliTranslator, localeFromPosix } from "./i18n";

describe("localeFromPosix", () => {
  test("reads POSIX locales as Teak languages", () => {
    expect(localeFromPosix("de_DE.UTF-8")).toBe("de");
    expect(localeFromPosix("pt_PT")).toBe("pt-BR");
    expect(localeFromPosix("zh_CN.UTF-8")).toBe("zh-Hans");
    expect(localeFromPosix("zh-Hans")).toBe("zh-Hans");
    expect(localeFromPosix("ja_JP@euro")).toBe("ja");
  });

  test("leaves C, POSIX, traditional Chinese and unknown languages alone", () => {
    expect(localeFromPosix("C")).toBeNull();
    expect(localeFromPosix("POSIX")).toBeNull();
    expect(localeFromPosix("zh_TW")).toBeNull();
    expect(localeFromPosix("nl_NL")).toBeNull();
    expect(localeFromPosix(undefined)).toBeNull();
  });
});

describe("cliLocale", () => {
  const withConfig = (saved: string | null, run: () => void) => {
    const dir = mkdtempSync(path.join(tmpdir(), "teak-cli-i18n-"));
    const previous = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = dir;
    try {
      if (saved) {
        const teak = path.join(dir, "teak");
        mkdirSync(teak);
        writeFileSync(path.join(teak, "language"), `${saved}\n`);
      }
      run();
    } finally {
      if (previous === undefined) {
        delete process.env.XDG_CONFIG_HOME;
      } else {
        process.env.XDG_CONFIG_HOME = previous;
      }
      rmSync(dir, { force: true, recursive: true });
    }
  };

  test("--json is English, even with TEAK_LANG", () => {
    expect(cliLocale({ TEAK_LANG: "ko" }, ["teak", "--json"])).toBe("en");
  });

  test("TEAK_LANG wins over CI, agents and tests", () => {
    expect(cliLocale({ CI: "true", TEAK_LANG: "ko" }, ["teak"])).toBe("ko");
    expect(cliLocale({ NODE_ENV: "test", TEAK_LANG: "ko" }, ["teak"])).toBe(
      "ko"
    );
  });

  test("--json, CI and tests read English", () => {
    withConfig("de", () => {
      expect(
        cliLocale({ LANG: "fr_FR.UTF-8" }, ["teak", "list", "--json"])
      ).toBe("en");
      expect(cliLocale({ CI: "true", LANG: "fr_FR.UTF-8" }, ["teak"])).toBe(
        "en"
      );
      expect(cliLocale({ NODE_ENV: "test", LANG: "fr_FR" }, ["teak"])).toBe(
        "en"
      );
    });
  });

  test("the account's language comes before the system's", () => {
    withConfig("ja", () => {
      expect(cliLocale({ LANG: "fr_FR.UTF-8" }, ["teak"])).toBe("ja");
    });
  });

  test("then LC_ALL, LC_MESSAGES and LANG, then English", () => {
    withConfig(null, () => {
      expect(
        cliLocale({ LANG: "fr_FR", LC_ALL: "es_ES", LC_MESSAGES: "de_DE" }, [
          "teak",
        ])
      ).toBe("es");
      expect(cliLocale({ LANG: "fr_FR", LC_MESSAGES: "de_DE" }, ["teak"])).toBe(
        "de"
      );
      expect(cliLocale({ LANG: "C.UTF-8" }, ["teak"])).toBe("en");
    });
  });
});

describe("cliTranslator", () => {
  test("speaks the chosen language, with plurals", () => {
    expect(cliTranslator("de").t("common.cards", { count: 1 })).toBe("1 Karte");
    expect(cliTranslator("es").t("list.empty.trash")).toBe(
      "La papelera está vacía."
    );
    expect(cliTranslator("en").t("common.cards", { count: 2 })).toBe("2 cards");
  });
});
