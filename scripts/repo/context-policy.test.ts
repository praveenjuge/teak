import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { preProcessFile } from "typescript";

const root = join(import.meta.dir, "../..");
const tracked = (await Bun.$`git ls-files -z`.cwd(root).quiet().text())
  .split("\0")
  .filter(Boolean);

const archive = /(?:^|\/)\.?(?:plans?|archives?)\//i;

test("plans and archives stay out of the tracked tree", () => {
  expect(tracked.filter((path) => archive.test(path))).toEqual([]);
  expect(
    [
      "plans/x",
      ".agents/Archive/x",
      "docs/.plans/x",
      "app/archive.tsx",
      "pageArchive/x",
    ].filter((path) => archive.test(path))
  ).toEqual(["plans/x", ".agents/Archive/x", "docs/.plans/x"]);
});

test("use AGENTS.md for agent instructions so both clients read the same rules", () => {
  expect(tracked.filter((path) => /(^|\/)CLAUDE\.md$/i.test(path))).toEqual([]);
});

const shared = "packages/shared/";
/** Packages that run the same in a browser, a Worker and the CLI. */
const PORTABLE = new Set([
  "@formatjs/icu-messageformat-parser",
  "@formatjs/icu-messageformat-parser/printer.js",
  "decode-named-character-reference",
  "effect",
  "marked",
  "use-intl/core",
  "use-intl/format-message",
]);
const externalImports = (path: string, source: string) =>
  preProcessFile(source, true, true)
    .importedFiles.map(({ fileName }) => fileName)
    .filter((name) => {
      if (name.startsWith(".")) {
        return !posix.join(posix.dirname(path), name).startsWith(shared);
      }
      return !PORTABLE.has(name);
    });

test("shared helpers stay portable across browsers, Workers and the CLI", () => {
  expect(
    externalImports(
      "packages/shared/a.ts",
      `
    import type { Doc } from "@teak/api";
    export * from "cloudflare:workers";
    import("../api/src/app");
    import "./types";
  `
    )
  ).toEqual(["@teak/api", "cloudflare:workers", "../api/src/app"]);
  const files = tracked.filter(
    (path) =>
      path.startsWith(shared) &&
      /\.[cm]?tsx?$/.test(path) &&
      !path.startsWith("packages/shared/__tests__/") &&
      // Test helpers, which only tests import.
      !path.startsWith("packages/shared/testing/")
  );
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((path) => /\.(test|spec)\./.test(path))).toEqual([]);
  expect(
    files.flatMap((path) =>
      externalImports(path, readFileSync(join(root, path), "utf8")).map(
        (name) => `${path} imports ${name}`
      )
    )
  ).toEqual([]);
});

test("put web unit tests in a __tests__ folder under apps/web/src", () => {
  const misplaced = tracked.filter(
    (path) =>
      path.startsWith("apps/web/") &&
      /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path) &&
      !/^apps\/web\/src\/(?:.*\/)?__tests__\//.test(path)
  );
  expect(misplaced).toEqual([]);
});
