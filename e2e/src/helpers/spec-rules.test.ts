import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..");
/**
 * `yield* Effect.promise(() => browser.goto(...))` returns before the page
 * answers clicks, so the next click can be lost. Specs that act on a page
 * while it loads keep the promise instead of waiting for it.
 */
const WAITED_GOTO =
  /yield\*\s+Effect\.promise\(\(\)\s*=>\s*browser\.goto\((?!"about:blank")/;

/** A wait of a fixed time: too long on a fast run, too short on a slow one. */
const FIXED_WAIT = /Effect\.sleep\(\s*["\d]/;

test("specs wait for something, never for a fixed time", () => {
  const specs = [...new Bun.Glob("**/*.e2e.ts").scanSync(SRC)].sort();
  expect(
    specs.filter((file) =>
      FIXED_WAIT.test(readFileSync(join(SRC, file), "utf8"))
    ),
    "use an expect that retries, eventually, pageIdle or browser.clock"
  ).toEqual([]);
});

test("specs open the app with gotoApp, which waits until it's ready", () => {
  const specs = [
    ...new Bun.Glob("{web,journey,matrix}/*.e2e.ts").scanSync(SRC),
  ].sort();
  expect(specs.length).toBeGreaterThan(50);
  expect(
    specs.filter((file) =>
      WAITED_GOTO.test(readFileSync(join(SRC, file), "utf8"))
    )
  ).toEqual([]);
});
