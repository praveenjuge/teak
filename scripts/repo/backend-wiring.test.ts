import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BACKEND_TICK } from "@teak/shared/cronSchedules";

// Checks that the backend's own definitions match files in other workspaces:
// the Core Worker's Wrangler configs. They live here,
// with the other repository checks, because these tests read the whole tree.

const ROOT = join(import.meta.dir, "../..");

const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");

describe("Core Worker Cron Triggers", () => {
  const config = (file: string) =>
    Bun.JSONC.parse(read(file)) as {
      triggers?: { crons?: string[] };
    };

  // Every cron runs from the backend tick.
  test.each([
    "apps/core-worker/wrangler.jsonc",
    "apps/core-worker/self-host/wrangler.jsonc",
  ])("the Cron Triggers in %s are the backend tick", (file) => {
    expect(config(file).triggers?.crons ?? []).toEqual([BACKEND_TICK]);
  });
});
