import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { preProcessFile } from "typescript";

const root = join(import.meta.dir, "../..");
const tracked = (await Bun.$`git ls-files -z`.cwd(root).quiet().text())
  .split("\0")
  .filter((path) => path && existsSync(join(root, path)));
const read = (path: string) => readFileSync(join(root, path), "utf8");

/**
 * Teak edits notes with its own editor and reads Markdown in one place
 * (`packages/shared/text/markdownTokens.ts`). Two readers disagree about some
 * note sooner or later, and highlights are tied to what the one says.
 */

const EDITORS =
  /^(?:@tiptap\/|prosemirror-|@lexical\/|lexical$|slate|quill|@codemirror\/|@blocknote\/|@milkdown\/|draft-js)/u;
const READER = "packages/shared/text/markdownTokens.ts";
const packagesOf = (path: string) =>
  preProcessFile(read(path), true, true).importedFiles.map(
    ({ fileName }) => fileName
  );

test("no workspace depends on somebody else's editor", () => {
  const found = tracked
    .filter((path) => path.endsWith("package.json"))
    .flatMap((path) => {
      const { dependencies, devDependencies } = JSON.parse(read(path));
      return Object.keys({ ...dependencies, ...devDependencies })
        .filter((name) => EDITORS.test(name))
        .map((name) => `${path}: ${name}`);
    });
  expect(found).toEqual([]);
});

test("Markdown is read in one file", () => {
  const readers = tracked
    .filter((path) => /\.tsx?$/u.test(path))
    .filter((path) => read(path).includes("Marked"))
    .filter((path) => packagesOf(path).includes("marked"));
  expect(readers).toEqual([READER]);
});
