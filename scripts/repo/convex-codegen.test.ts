import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const CONVEX_DIR = join(import.meta.dir, "../../packages/convex");

const ENTRY_EXTENSIONS = [
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".jsx",
];

const insideNestedComponent = (file: string): boolean => {
  for (let dir = dirname(file); dir !== "."; dir = dirname(dir)) {
    if (existsSync(join(CONVEX_DIR, dir, "convex.config.ts"))) {
      return true;
    }
  }
  return false;
};

const isEntryPoint = (file: string): boolean => {
  const base = basename(file);
  if (!ENTRY_EXTENSIONS.some((extension) => file.endsWith(extension))) {
    return false;
  }
  if (
    file.startsWith("_generated/") ||
    base.startsWith(".") ||
    base.startsWith("#") ||
    base === "schema.ts" ||
    base === "schema.js" ||
    (base.match(/\./g) ?? []).length > 1 ||
    file.includes(" ") ||
    insideNestedComponent(file)
  ) {
    return false;
  }
  if (!(file.endsWith(".ts") || file.endsWith(".tsx"))) {
    return true;
  }
  return /^\s{0,100}(import|export)/m.test(
    readFileSync(join(CONVEX_DIR, file), "utf8")
  );
};

const codegenModules = (): string[] =>
  spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: CONVEX_DIR,
    encoding: "utf8",
  })
    .stdout.split("\n")
    .filter(
      (file) => file && existsSync(join(CONVEX_DIR, file)) && isEntryPoint(file)
    )
    .map((file) => file.slice(0, file.lastIndexOf(".")))
    .sort();

const committedModules = (): string[] => {
  const dts = readFileSync(join(CONVEX_DIR, "_generated/api.d.ts"), "utf8");
  const start = dts.indexOf("declare const fullApi");
  const block = dts.slice(start, dts.indexOf("}>;", start));
  return [...block.matchAll(/^\s+"?([\w/-]+)"?: typeof /gm)]
    .map((match) => match[1] ?? "")
    .sort();
};

test("packages/convex/_generated/api.d.ts lists every Convex module", () => {
  const expected = codegenModules();
  const committed = committedModules();
  expect(
    {
      missing: expected.filter((module) => !committed.includes(module)),
      stale: committed.filter((module) => !expected.includes(module)),
    },
    "api.d.ts is stale. Run `bunx convex codegen` in packages/convex (or `bun run dev`) and commit packages/convex/_generated."
  ).toEqual({ missing: [], stale: [] });
});
