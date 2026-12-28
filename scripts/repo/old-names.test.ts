import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The backend used to be called the Core Worker, in `apps/core-worker`, and
// the end-to-end suite lived in `packages/tests`. The translations lived in
// `packages/i18n` before `packages/shared/i18n`. Those names stay only where
// they are history, or where Cloudflare or a self-hosted Teak still uses them.

const ROOT = join(import.meta.dir, "../..");
const SELF = "scripts/repo/old-names.test.ts";
const OLD_NAME =
  /core[-_ ]?worker|packages\/(?:tests|i18n)|@teak\/(?:tests|i18n)/i;

/** Lines that may keep an old name, by file. */
const KEPT: Record<string, RegExp> = {
  // Cloudflare can't move a container app to a new name.
  "apps/backend/self-host/wrangler.jsonc":
    /teak-core-worker-(?:mediarenderer|linkfetcher)/,
  "scripts/cloudflare/self-host-wrangler.ts":
    /renamed from teak-core-worker|CONTAINER_PREFIX = "teak-core-worker"/,
  // History.
  "apps/docs/content/blog/from-link-to-card.mdx": OLD_NAME,
  "apps/docs/content/changelog/december-2026.mdx": /was `teak-core-worker`/,
  "apps/docs/content/docs/(open-source)/self-hosting.mdx":
    /\*\*Upgrading from `teak-core-worker`/,
  "scripts/screenshots/docs/mocks.ts": /Starts one Cloudflare Workflow/,
  "scripts/screenshots/docs/shots.ts": /A save goes to Convex/,
  // Made-up hosts.
  "apps/web/src/components/media/__tests__/mediaRecovery.test.ts":
    /core-worker-dev\./,
};

const git = (args: string[]): string[] => {
  const result = Bun.spawnSync(["git", ...args], { cwd: ROOT });
  // `git grep` exits 1 when nothing matches.
  if ((result.exitCode ?? 2) > 1) {
    throw new Error(`git ${args[0]} failed: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().split("\n").filter(Boolean);
};

test("no file or folder uses an old name", () => {
  expect(
    git(["ls-files", "-co", "--exclude-standard"]).filter((path) =>
      OLD_NAME.test(path)
    )
  ).toEqual([]);
});

test("the old names stay only where they are kept on purpose", () => {
  const files = git([
    "grep",
    "--untracked",
    "-lIiE",
    "core[-_ ]?worker|packages/(tests|i18n)|@teak/(tests|i18n)",
  ]).filter((path) => path !== SELF);
  const found = files.flatMap((path) =>
    readFileSync(join(ROOT, path), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        OLD_NAME.test(line) && !KEPT[path]?.test(line)
          ? [`${path}:${index + 1}: ${line.trim().slice(0, 120)}`]
          : []
      )
  );
  expect(found).toEqual([]);
});
