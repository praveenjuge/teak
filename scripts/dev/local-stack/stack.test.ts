import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reusableE2eBuild } from "./stack.ts";

const VARS = { VITE_PUBLIC_TEAK_API_URL: "http://localhost:4102/api" };
const CI = { TEAK_E2E_WEB_PREBUILT: "1" };

const dirs: string[] = [];
const webDir = (files: { stamp?: string; previewConfig?: boolean }) => {
  const dir = mkdtempSync(join(tmpdir(), "teak-e2e-web-"));
  dirs.push(dir);
  if (files.stamp !== undefined) {
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "dist/.e2e-build.json"), files.stamp);
  }
  if (files.previewConfig) {
    mkdirSync(join(dir, ".wrangler/deploy"), { recursive: true });
    writeFileSync(
      join(dir, ".wrangler/deploy/config.json"),
      '{"configPath":"../../dist/server/wrangler.json"}'
    );
  }
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("reusableE2eBuild", () => {
  test("serves a restored build made with the same settings", () => {
    const dir = webDir({ stamp: JSON.stringify(VARS), previewConfig: true });
    expect(reusableE2eBuild(VARS, CI, dir)).toBe(true);
  });

  test("rebuilds when vite preview's Worker config redirect is missing", () => {
    const dir = webDir({ stamp: JSON.stringify(VARS) });
    expect(reusableE2eBuild(VARS, CI, dir)).toBe(false);
  });

  test("rebuilds a build made with other settings", () => {
    const dir = webDir({ stamp: "{}", previewConfig: true });
    expect(reusableE2eBuild(VARS, CI, dir)).toBe(false);
  });

  test("always rebuilds outside CI", () => {
    const dir = webDir({ stamp: JSON.stringify(VARS), previewConfig: true });
    expect(reusableE2eBuild(VARS, {}, dir)).toBe(false);
  });
});
