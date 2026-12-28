import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts" }),
  tsx: new Bun.Transpiler({ loader: "tsx" }),
};

function staticEditorImports(entry: string): string[] {
  const seen = new Set<string>();
  const chains: string[] = [];
  const pending: { chain: string[]; file: string }[] = [
    { chain: [entry], file: entry },
  ];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { chain, file } = next;
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    const transpiler = file.endsWith(".tsx") ? transpilers.tsx : transpilers.ts;
    for (const { kind, path } of transpiler.scanImports(
      readFileSync(file, "utf8")
    )) {
      if (kind !== "import-statement") {
        continue;
      }
      let resolved: string;
      try {
        resolved = Bun.resolveSync(path, dirname(file));
      } catch {
        continue;
      }
      if (resolved.endsWith("/note/noteEditor.ts")) {
        chains.push([...chain, resolved].join(" -> "));
      } else if (!(
        resolved.includes("node_modules") || !/\.tsx?$/.test(resolved)
      )) {
        pending.push({ chain: [...chain, resolved], file: resolved });
      }
    }
  }
  return chains;
}

const source = (path: string) => join(import.meta.dir, "../../..", path);

describe("the first page load", () => {
  test.each([
    "screens/LibraryScreen.ts",
    "components/text-editor/noteCapture.ts",
  ])("%s reaches the rich editor only through a lazy import", (entry) => {
    expect(staticEditorImports(source(entry))).toEqual([]);
  });

  test("the rich editor itself is found, so the check can fail", () => {
    expect(
      staticEditorImports(source("components/text-editor/richEditor.ts")).length
    ).toBeGreaterThan(0);
  });
});
