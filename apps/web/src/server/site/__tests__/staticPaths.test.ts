import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import path from "node:path";
import { SITE_STATIC_PATHS } from "../staticPaths";

const SITE_PUBLIC = path.resolve(import.meta.dir, "../../../../../docs/public");

// Kept on the Worker: the app's stand-in, .well-known (files without an
// extension, some answered by the Core Worker), and robots.txt, which
// crawlers read beside the pages.
const THROUGH_WORKER = new Set([".well-known", "app", "robots.txt"]);

describe("SITE_STATIC_PATHS", () => {
  test("covers every file and folder in apps/docs/public", () => {
    const listed = new Set<string>(SITE_STATIC_PATHS);
    const missing = readdirSync(SITE_PUBLIC, { withFileTypes: true })
      .filter((entry) => !THROUGH_WORKER.has(entry.name))
      .map((entry) =>
        entry.isDirectory() ? `/${entry.name}/*` : `/${entry.name}`
      )
      .filter((pattern) => !listed.has(pattern));
    expect(missing).toEqual([]);
  });

  test("never skips the Worker for a page or for the app", () => {
    for (const pattern of SITE_STATIC_PATHS) {
      expect(pattern === "/app" || pattern.startsWith("/app/")).toBe(false);
      // A folder's files, or one file with an extension: never a page path,
      // which may need its Markdown twin.
      expect(pattern.endsWith("/*") || /\.[a-z]+$/.test(pattern)).toBe(true);
    }
  });
});
