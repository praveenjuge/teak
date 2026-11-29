import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const CONVEX_DIR = join(import.meta.dir, "../../packages/convex");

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

const LEADING_TRIVIA = /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)+/;
const DIRECTIVE = /^(["'])([^"'\n]*)\1\s*;?/;

const hasUseNodeDirective = (source: string): boolean => {
  let rest = source;
  for (;;) {
    rest = rest.replace(LEADING_TRIVIA, "");
    const directive = DIRECTIVE.exec(rest);
    if (!directive) {
      return false;
    }
    if (directive[2] === "use node") {
      return true;
    }
    rest = rest.slice(directive[0].length);
  }
};

export interface ConvexModule {
  file: string;
  module: string;
  runtime: "isolate" | "node";
  source: string;
}

const insideNestedComponent = (file: string): boolean => {
  for (let dir = dirname(file); dir !== "."; dir = dirname(dir)) {
    if (existsSync(join(CONVEX_DIR, dir, "convex.config.ts"))) {
      return true;
    }
  }
  return false;
};

const skippedByCodegen = (file: string): boolean => {
  const base = basename(file);
  return (
    !ENTRY_EXTENSIONS.some((extension) => file.endsWith(extension)) ||
    file.startsWith("_generated/") ||
    base.startsWith(".") ||
    base.startsWith("#") ||
    base === "schema.ts" ||
    base === "schema.js" ||
    (base.match(/\./g) ?? []).length > 1 ||
    file.includes(" ") ||
    insideNestedComponent(file)
  );
};

const isTypeScript = (file: string): boolean =>
  file.endsWith(".ts") || file.endsWith(".tsx");

// The entry points `convex codegen` and `convex deploy` see, with the skip
// rules of the CLI's bundler `entryPoints`, which can't be imported outside
// its bundle.
export const convexModules = (): ConvexModule[] =>
  spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: CONVEX_DIR,
    encoding: "utf8",
  })
    .stdout.split("\n")
    .filter(
      (file) =>
        file && existsSync(join(CONVEX_DIR, file)) && !skippedByCodegen(file)
    )
    .map((file) => ({
      file,
      module: file.slice(0, file.lastIndexOf(".")),
      source: readFileSync(join(CONVEX_DIR, file), "utf8"),
    }))
    .filter(
      ({ file, source }) =>
        !isTypeScript(file) || /^\s{0,100}(import|export)/m.test(source)
    )
    .map(
      (entry): ConvexModule => ({
        ...entry,
        runtime: hasUseNodeDirective(entry.source) ? "node" : "isolate",
      })
    )
    .sort((a, b) => a.module.localeCompare(b.module));
