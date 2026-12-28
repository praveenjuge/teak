import type { Plugin } from "vite";

/**
 * The top-level message namespaces the extension reads. Every other part of
 * packages/shared/i18n's catalogs is the web app's (about 95% of each file), so the
 * build leaves it out of the popup and background bundles.
 * __tests__/vite/extensionMessages.test.ts checks the extension's code only
 * asks for these.
 */
export const EXTENSION_NAMESPACES: readonly string[] = ["extension"];

// The web app's catalogs, one per language; not messages/cli or messages/native.
const CATALOG =
  /[/\\]packages[/\\]shared[/\\]i18n[/\\]messages[/\\][^/\\]+\.json$/;

export const isMessageCatalog = (id: string) =>
  CATALOG.test(id.split("?")[0] ?? id);

/** A catalog's JSON with only the given top-level namespaces. */
export const keepNamespaces = (
  json: string,
  namespaces: readonly string[] = EXTENSION_NAMESPACES
) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(JSON.parse(json) as Record<string, unknown>).filter(
        ([namespace]) => namespaces.includes(namespace)
      )
    )
  );

/**
 * Trims each catalog to the extension's namespaces before Vite turns it
 * into a module, so English (in the bundles) and each language's chunk
 * (loaded on demand) carry only the strings the extension shows. Types are
 * unchanged: the code still sees the full `Messages` shape.
 */
export const extensionMessages = (): Plugin => ({
  name: "teak:extension-messages",
  enforce: "pre",
  transform(code, id) {
    return isMessageCatalog(id)
      ? { code: keepNamespaces(code), map: null }
      : null;
  },
});
