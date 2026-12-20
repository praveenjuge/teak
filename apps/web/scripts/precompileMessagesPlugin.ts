import compile from "icu-minify/compile";
import type { Plugin } from "vite";

/**
 * The web app's message catalogs (packages/i18n/messages/*.json),
 * compiled from ICU text into icu-minify's small array form as they are
 * bundled. use-intl then formats them with its format-only build
 * (vite.config.ts aliases `use-intl/format-message`), so
 * `intl-messageformat` and the ICU parser (~10 KB gz) leave the first
 * load, and each catalog gets smaller. Only plain imports are compiled:
 * `en.json?source` keeps the ICU text (the pseudo-locale reads it).
 */
const CATALOG =
  /[\\/]packages[\\/]i18n[\\/]messages[\\/][^\\/]+\.json(\?source)?$/;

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

export function precompileMessagesPlugin(): Plugin {
  return {
    name: "teak:precompile-messages",
    enforce: "pre",
    transform(code, id) {
      if (!CATALOG.test(id)) {
        return null;
      }
      const source = JSON.parse(code) as Catalog;
      const compiled = id.endsWith("?source") ? source : compileCatalog(source);
      // A module, not JSON: by now Vite has already turned the file into one.
      return {
        code: `export default JSON.parse(${JSON.stringify(JSON.stringify(compiled))});`,
        map: null,
        moduleType: "js",
      };
    },
  };
}
