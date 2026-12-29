import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { Glob } from "bun";
import {
  APP_CATALOG,
  renderCatalogs,
  SHARED_CATALOG,
} from "../scripts/vadivam-symbols";

const APPLE = join(import.meta.dir, "..");
const ICON_NAME = /"([a-z0-9]+(?:-[a-z0-9]+)*)"/g;
const ICON_CALL = /\bicon: |\bimage: |\bImage\(|tabIcon\(|\bsymbol: /;
const SYMBOL_BLOCK =
  /^(\s*)(?:public |private |static |nonisolated )*(?:var|func) \w*[sS]ymbol\b/;

const iconNamesInSwift = async (sources: string[]) => {
  const names = new Map<string, string>();
  for (const dir of sources) {
    const files = dir.endsWith(".swift")
      ? [""]
      : new Glob("**/*.swift").scanSync(join(APPLE, dir));
    for (const file of files) {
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

const symbolsIn = (catalog: string) =>
  readdirSync(catalog)
    .filter((name) => name.endsWith(".symbolset"))
    .map((name) => name.replace(".symbolset", ""));

test("the committed Vadivam catalogs match what the pinned package renders", async () => {
  for (const [catalog, files] of renderCatalogs()) {
    for (const [path, contents] of files) {
      expect(await Bun.file(join(catalog, path)).text(), path).toBe(contents);
    }
    const committed = new Glob("**/*").scanSync(catalog);
    expect([...committed].sort()).toEqual([...files.keys()].sort());
  }
});

test("every icon the app names is in a Vadivam catalog", async () => {
  const symbols = new Set([
    ...symbolsIn(APP_CATALOG),
    ...symbolsIn(SHARED_CATALOG),
  ]);
  for (const name of ["house", "folder", "circle-plus", "settings"]) {
    expect(symbols.has(`${name}-solid`), `${name}-solid`).toBe(true);
  }
  const missing = [
    ...(await iconNamesInSwift([
      "Teak",
      "ShareExtension",
      "TeakWidgets",
      "Packages/TeakKit/Sources",
    ])),
  ].filter(([name]) => !symbols.has(name));
  expect(missing).toEqual([]);
});

test("every icon the extensions name is in the catalog they carry", async () => {
  const symbols = new Set(symbolsIn(SHARED_CATALOG));
  const missing = [
    ...(await iconNamesInSwift([
      "ShareExtension",
      "TeakWidgets",
      "Teak/Intents/OpenAppIntents.swift",
      "Packages/TeakKit/Sources/TeakCore/Models/Card.swift",
    ])),
  ].filter(([name]) => !symbols.has(name));
  expect(missing).toEqual([]);
});
