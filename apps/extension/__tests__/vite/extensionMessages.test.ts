import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EXTENSION_NAMESPACES,
  isMessageCatalog,
  keepNamespaces,
} from "../../vite/extensionMessages";

const ROOT = join(import.meta.dir, "../..");

const sourceFiles = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts"))
    .map((path) => join(dir, path));

// Every way the extension names a namespace: translate(i18n, "x.y"),
// createTeakTranslator(locale, messages, "x.y"), and a named import from a
// catalog JSON file.
const namespacesUsed = () => {
  const used = new Map<string, string>();
  for (const file of [
    ...sourceFiles("entrypoints"),
    ...sourceFiles("lib"),
    ...sourceFiles("types"),
  ]) {
    const code = readFileSync(join(ROOT, file), "utf8");
    for (const match of code.matchAll(
      /(?:translate|createTeakTranslator)(?:<[^>]*>)?\([^)]*?"([A-Za-z]+)[."]/g
    )) {
      used.set(match[1] ?? "", file);
    }
    for (const match of code.matchAll(
      /import\s*\{([^}]*)\}\s*from\s*"@teak\/i18n\/messages\/[^/"]+\.json"/g
    )) {
      for (const name of (match[1] ?? "").split(",")) {
        used.set(name.trim().split(/\s+as\s+/)[0] ?? "", file);
      }
    }
  }
  used.delete("");
  return used;
};

describe("extension message catalogs", () => {
  test("trims a catalog to the extension's namespaces", () => {
    const json = JSON.stringify({
      cards: { title: "Cards" },
      extension: { popup: { save: "Save" } },
      settings: { title: "Settings" },
    });
    expect(JSON.parse(keepNamespaces(json))).toEqual({
      extension: { popup: { save: "Save" } },
    });
  });

  test("applies to the web catalogs only, not the CLI's or native apps'", () => {
    expect(
      isMessageCatalog("/repo/packages/shared/i18n/messages/de.json")
    ).toBe(true);
    expect(
      isMessageCatalog("/repo/packages/shared/i18n/messages/pt-BR.json?import")
    ).toBe(true);
    expect(
      isMessageCatalog("/repo/packages/shared/i18n/messages/cli/de.json")
    ).toBe(false);
    expect(
      isMessageCatalog("/repo/packages/shared/i18n/messages/native/en.json")
    ).toBe(false);
    expect(isMessageCatalog("/repo/packages/shared/i18n/messages.ts")).toBe(
      false
    );
  });

  test("the extension only reads the namespaces the build keeps", () => {
    const used = namespacesUsed();
    expect(used.size).toBeGreaterThan(0);
    const missing = [...used].filter(
      ([namespace]) => !EXTENSION_NAMESPACES.includes(namespace)
    );
    expect(missing).toEqual([]);
  });
});
