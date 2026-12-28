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

export function precompileMessagesPlugin(): Plugin {
  return {
    name: "teak:precompile-messages",
    enforce: "pre",
    transform(code, id) {
      if (!CATALOG.test(id)) {
        return null;
      }
      const compiled = compileCatalog(JSON.parse(code) as Catalog);
      // A module, not JSON: by now Vite has already turned the file into one.
      return {
        code: `export default JSON.parse(${JSON.stringify(JSON.stringify(compiled))});`,
        map: null,
        moduleType: "js",
      };
    },
  };
}
