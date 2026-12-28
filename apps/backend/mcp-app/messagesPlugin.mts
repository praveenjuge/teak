import compile from "icu-minify/compile";
import type { Plugin } from "vite";

const CATALOG =
  /[\\/]packages[\\/]shared[\\/]i18n[\\/]messages[\\/][^\\/]+\.json$/;

interface Catalog {
  [key: string]: string | Catalog;
}

const compiled = (catalog: Catalog = {}): object =>
  Object.fromEntries(
    Object.entries(catalog).map(([key, value]) => [
      key,
      typeof value === "string" ? compile(value) : compiled(value),
    ])
  );

/**
 * Keeps only the view's messages from each catalog, compiled from ICU text
 * as the web app's are (apps/web/scripts/precompileMessagesPlugin.ts), so
 * the ICU parser stays out of the view.
 */
export const messagesPlugin = (): Plugin => ({
  name: "teak:mcp-app-messages",
  enforce: "pre",
  transform(code, id) {
    if (!CATALOG.test(id)) {
      return null;
    }
    const { cards, mcpApp } = JSON.parse(code) as {
      cards?: { types?: Catalog };
      mcpApp?: Catalog;
    };
    const messages = {
      cards: { types: compiled(cards?.types) },
      mcpApp: compiled(mcpApp),
    };
    return {
      code: `export default ${JSON.stringify(messages)};`,
      map: null,
      moduleType: "js",
    };
  },
});
