import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BROWSER_CODE,
  BROWSER_TEST,
  failedTests,
  testPlan,
  testSummary,
} from "./check-backend.ts";

const follows = "--changed=abc";
const withoutBrowser = `--path-ignore-patterns=${BROWSER_TEST}`;

describe("which backend tests a change runs", () => {
  test("follows imports from an ordinary change, without the browser test", () => {
    const { args } = testPlan(
      ["apps/core-worker/src/retry.ts", "packages/shared/files/ssrf.ts"],
      "abc"
    );
    expect(args).toContain(follows);
    expect(args).toContain(withoutBrowser);
  });

  test("keeps the browser test for the code it renders with", () => {
    const { args } = testPlan(
      ["apps/core-worker/src/media/browserRender.ts"],
      "abc"
    );
    expect(args).toContain(follows);
    expect(args).not.toContain(withoutBrowser);
  });

  test.each([
    "apps/core-worker/wrangler.jsonc",
    "apps/core-worker/src/test/v1Answers.ts",
    "bun.lock",
  ])("runs every test when %s changes, which no import reaches", (path) => {
    const { args } = testPlan([path], "abc");
    expect(args).not.toContain(follows);
    expect(args).not.toContain(withoutBrowser);
  });

  test("the browser test it leaves out exists", () => {
    expect(
      existsSync(join(import.meta.dir, "../../apps/core-worker", BROWSER_TEST))
    ).toBe(true);
  });

  test("Unit Tests runs the browser test when the same code changes", () => {
    const workflow = readFileSync(
      join(import.meta.dir, "../../.github/workflows/unit-tests.yml"),
      "utf8"
    );
    const paths = /^ +changed rendering (.+)$/m.exec(workflow)?.[1];
    expect(paths?.split(" ")).toEqual(BROWSER_CODE);
  });
});

describe("what it prints", () => {
  const output = [
    "--changed: 1 changed file, running 2/225 test files",
    "",
    "src/quiet.test.ts:",
    "WARN: a log line",
    "",
    "src/broken.test.ts:",
    "{",
    '  message: "embedding_output_invalid",',
    "}",
    "error: expect(received).toBe(expected)",
    "(fail) refuses a stale write [2.28ms]",
    "",
    " 9 pass",
    " 1 fail",
    "Ran 10 tests across 2 files. [475.00ms]",
  ].join("\n");

  test("shows the failing files and drops the logs of the others", () => {
    const shown = failedTests(output);
    expect(shown).toStartWith("src/broken.test.ts:\nerror: expect(received)");
    expect(shown).toContain("(fail) refuses a stale write");
  });

  test("shows everything when the run broke before any test", () => {
    expect(failedTests("bunfig.toml: syntax problem\n")).toBe(
      "bunfig.toml: syntax problem"
    );
  });

  test("stops after 200 lines when everything broke", () => {
    const shown = failedTests("error: no such module\n".repeat(250));
    expect(shown.split("\n")).toHaveLength(201);
    expect(shown).toEndWith("... and 50 more lines");
  });

  test("counts what ran", () => {
    expect(testSummary(output)).toBe("10 tests across 2 files");
    expect(testSummary("--changed: no test files are affected")).toBe(
      "no tests ran"
    );
  });
});
