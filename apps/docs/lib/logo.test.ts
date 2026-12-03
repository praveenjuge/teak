import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const logo = readFileSync(join(root, "components/Logo.astro"), "utf-8");

describe("Logo", () => {
  test("points at the shared wordmark file instead of inlining its paths", () => {
    expect(logo).toContain('src="/logos/logo-light.svg"');
    expect(logo).not.toContain("<path");
    expect(logo).not.toContain("<svg");
  });

  test("the wordmark file it points at ships in public", () => {
    expect(existsSync(join(root, "public/logos/logo-light.svg"))).toBe(true);
  });
});
