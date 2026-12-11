import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { Glob } from "bun";
import { CATALOG_PATH, renderCatalog } from "../scripts/vadivam-symbols";

const APPLE = join(import.meta.dir, "..");
const ICON_NAME = /"([a-z0-9]+(?:-[a-z0-9]+)*)"/g;
// An icon API on the line, or a line in the body of a `symbol` property or function.
const ICON_CALL = /\bicon: |\bimage: |\bImage\(|tabIcon\(|\bsymbol: /;
const SYMBOL_BLOCK =
  /^(\s*)(?:public |private |static |nonisolated )*(?:var|func) \w*[sS]ymbol\b/;

/** Every icon name the Apple app passes by literal, with the files that pass it. */
const iconNamesInSwift = async () => {
  const names = new Map<string, string>();
  for (const dir of [
    "Teak",
    "ShareExtension",
    "TeakWidgets",
    "Packages/TeakKit/Sources",
  ]) {
    for (const file of new Glob("**/*.swift").scanSync(join(APPLE, dir))) {
      // The Mac-only menu bar and settings, and App Shortcuts, keep SF Symbols.
      if (
        file.includes("Platform/macOS") ||
        file.endsWith("TeakShortcuts.swift")
      ) {
        continue;
      }
      const path = join(APPLE, dir, file);
      let blockEnd: string | undefined;
      for (const line of (await Bun.file(path).text()).split("\n")) {
        const start = line.match(SYMBOL_BLOCK);
        // A one-line body has no closing line of its own.
        if (start && !line.trimEnd().endsWith("}")) {
          blockEnd = `${start[1]}}`;
        } else if (line === blockEnd) {
          blockEnd = undefined;
        }
        if (/systemImage|systemSymbolName/.test(line)) {
          continue;
        }
        if (!(blockEnd || ICON_CALL.test(line))) {
          continue;
        }
        for (const [, name] of line.matchAll(ICON_NAME)) {
          names.set(name as string, relative(APPLE, path));
        }
      }
    }
  }
  return names;
};

test("the committed Vadivam catalog matches what the pinned package renders", async () => {
  for (const [path, contents] of renderCatalog()) {
    expect(await Bun.file(join(CATALOG_PATH, path)).text(), path).toBe(
      contents
    );
  }
  const committed = new Glob("**/*").scanSync(CATALOG_PATH);
  expect([...committed].sort()).toEqual([...renderCatalog().keys()].sort());
});

test("every icon the app names is in the Vadivam catalog", async () => {
  const symbols = new Set(
    readdirSync(CATALOG_PATH)
      .filter((name) => name.endsWith(".symbolset"))
      .map((name) => name.replace(".symbolset", ""))
  );
  // Tabs add `-solid` to their outline name for the selected tab.
  for (const name of ["house", "folder", "circle-plus", "settings"]) {
    expect(symbols.has(`${name}-solid`), `${name}-solid`).toBe(true);
  }
  const missing = [...(await iconNamesInSwift())].filter(
    ([name]) => !symbols.has(name)
  );
  expect(missing).toEqual([]);
});
