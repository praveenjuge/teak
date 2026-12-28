import { join } from "node:path";
import { describe, expect, test } from "@teak/shared/testing/effectTest";

const WORKER_ROOT = join(import.meta.dir, "../..");

describe("the Worker's start", () => {
  // The first use of `Intl` or `toLocaleString` loads the language rules,
  // about 10 ms that every cold start would pay. Make the formatter on its
  // first use instead, or write the digits with `groupedDigits`.
  test("loads no language rules", () => {
    const { stdout, stderr } = Bun.spawnSync(
      [process.execPath, "src/test/startupProbe.ts"],
      { cwd: WORKER_ROOT }
    );
    expect(stdout.toString(), stderr.toString()).toBe(
      JSON.stringify({ loaded: true, uses: [] })
    );
  });
});
