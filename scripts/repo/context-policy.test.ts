import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { preProcessFile } from "typescript";

const root = join(import.meta.dir, "../..");
const tracked = execFileSync("git", ["ls-files", "-z"], {
  cwd: root,
  encoding: "utf8",
})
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

const shared = "packages/shared/";
const externalImports = (path: string, source: string) =>
  preProcessFile(source, true, true)
    .importedFiles.map(({ fileName }) => fileName)
    .filter((name) => {
      if (name.startsWith(".")) {
        return !posix.join(posix.dirname(path), name).startsWith(shared);
      }
      return name !== "marked" && name !== "decode-named-character-reference";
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
      !path.startsWith("packages/shared/__tests__/")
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
