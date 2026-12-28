import { readFileSync } from "node:fs";
import path from "node:path";
import compile from "icu-minify/compile";
import type { Plugin } from "vite";

/**
 * The web app's message catalogs (packages/shared/i18n/messages/*.json),
 * compiled from ICU text into icu-minify's small array form as they are
 * bundled. use-intl then formats them with its format-only build
 * (vite.config.ts aliases `use-intl/format-message`), so
 * `intl-messageformat` and the ICU parser (~10 KB gz) leave the first
 * load. The pseudo-locale works on compiled messages too
 * (packages/shared/i18n/pseudo.ts).
 */
const CATALOG =
  /[\\/]packages[\\/]shared[\\/]i18n[\\/]messages[\\/][^\\/]+\.json$/;

interface Catalog {
  [key: string]: unknown;
}

const compileCatalog = (catalog: Catalog): Catalog =>
  Object.fromEntries(
    Object.entries(catalog).map(([key, value]) => [
      key,
      typeof value === "string"
        ? compile(value)
        : compileCatalog(value as Catalog),
    ])
  );

const ENGLISH = /[\\/]i18n[\\/]messages[\\/]en\.json$/;
const SETTINGS_ENGLISH = /[\\/]src[\\/]lib[\\/]settingsEnglish\.ts$/;

/** Said only by the browser extension and the card view in AI chat apps. */
const OTHER_APPS = new Set(["extension", "mcpApp"]);

/** The Settings words that pages outside Settings show. The rest load with Settings. */
const FIRST_LOAD_SETTINGS = new Set([
  "header",
  "language",
  "nav",
  "skeleton",
  "errorAlert",
]);

const only = (catalog: Catalog, keep: (key: string) => boolean): Catalog =>
  Object.fromEntries(Object.entries(catalog).filter(([key]) => keep(key)));

/** English as the first load has it. */
export const firstLoadEnglish = (english: Catalog): Catalog => ({
  ...only(english, (key) => !OTHER_APPS.has(key)),
  settings: only(english.settings as Catalog, (key) =>
    FIRST_LOAD_SETTINGS.has(key)
  ),
});

/** What `src/lib/settingsEnglish.ts` adds to it. */
export const laterSettings = (english: Catalog): Catalog =>
  only(english.settings as Catalog, (key) => !FIRST_LOAD_SETTINGS.has(key));

/**
 * The settings words a module uses that only `settingsEnglish.ts` brings, so
 * the build can refuse one that doesn't import it.
 */
export const laterSettingsUsed = (code: string): string[] =>
  [...code.matchAll(/\bt\(\s*["'`]settings\.(\w+)/g)]
    .map(([, key = ""]) => key)
    .filter((key) => !FIRST_LOAD_SETTINGS.has(key));

// A module, not JSON: by now Vite has already turned the file into one.
const parsed = (catalog: Catalog) =>
  `JSON.parse(${JSON.stringify(JSON.stringify(compileCatalog(catalog)))})`;

export function precompileMessagesPlugin(): Plugin {
  const users = new Map<string, string[]>();
  let english = "";
  let building = false;
  return {
    name: "teak:precompile-messages",
    enforce: "pre",
    configResolved(config) {
      building = config.command === "build";
      english = path.resolve(
        config.root,
        "../../packages/shared/i18n/messages/en.json"
      );
    },
    transform(code, id) {
      const splits = building && this.environment.name === "client";
      if (splits && SETTINGS_ENGLISH.test(id)) {
        this.addWatchFile(english);
        const later = laterSettings(
          JSON.parse(readFileSync(english, "utf8")) as Catalog
        );
        return {
          code: code.replace("= {};", `= ${parsed(later)};`),
          map: null,
        };
      }
      if (!CATALOG.test(id)) {
        const used = splits ? laterSettingsUsed(code) : [];
        if (used.length > 0) {
          users.set(id, used);
        }
        return null;
      }
      const catalog = JSON.parse(code) as Catalog;
      const shipped =
        splits && ENGLISH.test(id) ? firstLoadEnglish(catalog) : catalog;
      return {
        code: `export default ${parsed(shipped)};`,
        map: null,
        moduleType: "js",
      };
    },
    generateBundle() {
      const reaches = (id: string, seen: Set<string>): boolean => {
        if (SETTINGS_ENGLISH.test(id)) {
          return true;
        }
        if (seen.has(id)) {
          return false;
        }
        seen.add(id);
        return (this.getModuleInfo(id)?.importedIds ?? []).some((next) =>
          reaches(next, seen)
        );
      };
      for (const [id, used] of users) {
        if (this.getModuleInfo(id) && !reaches(id, new Set())) {
          this.error(
            `${id} says settings.${used[0]}, which loads with Settings: import "@/lib/settingsEnglish" there, or add it to FIRST_LOAD_SETTINGS.`
          );
        }
      }
    },
  };
}
