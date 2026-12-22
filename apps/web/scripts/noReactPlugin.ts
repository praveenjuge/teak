import type { Plugin } from "vite";

const REACT = /^react(-dom)?(\/|$)/;

/**
 * Stops the build when something brings React back in. A package that asks
 * for it only in passing (a translation library did) still ships all of it.
 */
export function noReactPlugin(): Plugin {
  return {
    name: "teak:no-react",
    enforce: "pre",
    apply: "build",
    resolveId(source, importer) {
      if (REACT.test(source)) {
        this.error(
          `The web app doesn't ship React, but ${importer ?? "an entry"} imports "${source}".`
        );
      }
      return null;
    },
  };
}
