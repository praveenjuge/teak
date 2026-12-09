#!/usr/bin/env bun
/**
 * Writes every file Teak generates from another workspace's source. Two
 * groups are committed and checked by generated-copies.test.ts: Raycast's
 * done verbs and card link reader (Raycast ships outside the monorepo and
 * pins a published teak-sdk) and the self-host Wrangler config self-hosters
 * deploy. The rest are git-ignored and written by each workspace's
 * `generate` Turbo task, which typecheck, lint and test run first, and by
 * `bun install`: the extension's theme tokens and manifest strings and the
 * public API's types for the web app.
 *
 *   bun run generate                  # write every group
 *   bun run generate -- --check       # list stale committed copies, exit 1 if any
 *   bun run generate -- extension     # only one group
 */
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  renderSelfHostWrangler,
  SELF_HOST_WRANGLER_PATH,
} from "../cloudflare/self-host-wrangler";
import { renderExtensionLocales } from "./extension-locales";
import { EXTENSION_THEME_PATH, renderExtensionTheme } from "./extension-theme";
import {
  PUBLIC_API_TYPES_PATH,
  renderPublicApiTypes,
} from "./public-api-types";
import {
  renderTeakCardLinks,
  TEAK_CARD_LINKS_PATH,
} from "./raycast-card-links";
import { RAYCAST_TABLES_PATH, renderRaycastTables } from "./raycast-tables";

const ROOT = join(import.meta.dir, "../..");
const BIOME = join(ROOT, "node_modules/.bin/biome");

/** Formats a file the way `biome check` expects it, by its path. */
const biome = (path: string, contents: string): string => {
  const result = Bun.spawnSync([BIOME, "format", `--stdin-file-path=${path}`], {
    cwd: ROOT,
    stdin: new TextEncoder().encode(contents),
  });
  if (result.exitCode !== 0) {
    throw new Error(`biome couldn't format ${path}: ${result.stderr}`);
  }
  return result.stdout.toString();
};

const GROUPS = {
  extension: async () => {
    const files = await renderExtensionLocales();
    files.set(EXTENSION_THEME_PATH, await renderExtensionTheme());
    return files;
  },
  // Raycast's `ray lint` checks Prettier's formatting; the renderers apply it.
  raycast: async () =>
    new Map([
      [TEAK_CARD_LINKS_PATH, await renderTeakCardLinks()],
      [RAYCAST_TABLES_PATH, await renderRaycastTables()],
    ]),
  "api-types": async () =>
    new Map([[PUBLIC_API_TYPES_PATH, await renderPublicApiTypes()]]),
  "self-host": async () =>
    new Map([[SELF_HOST_WRANGLER_PATH, await renderSelfHostWrangler()]]),
} satisfies Record<string, () => Promise<Map<string, string>>>;

export type CopyGroup = keyof typeof GROUPS;

/** The groups whose files are committed rather than git-ignored. */
export const COMMITTED_GROUPS = [
  "raycast",
  "self-host",
] as const satisfies readonly CopyGroup[];

const LOCALES_DIR = "apps/extension/public/_locales";

/** Every generated file, by path from the repository root, as it should read. */
export const renderCopies = async (
  groups: readonly CopyGroup[] = Object.keys(GROUPS) as CopyGroup[]
): Promise<Map<string, string>> => {
  const files = new Map<string, string>();
  for (const group of groups) {
    for (const [path, contents] of await GROUPS[group]()) {
      // Biome skips git-ignored paths; Raycast's renderers apply Prettier.
      files.set(path, group === "self-host" ? biome(path, contents) : contents);
    }
  }
  return files;
};

/** Committed copies whose text differs from what their source renders. */
export const staleCopies = async (
  groups: readonly CopyGroup[] = COMMITTED_GROUPS
): Promise<string[]> => {
  const stale: string[] = [];
  for (const [path, contents] of await renderCopies(groups)) {
    const committed = await Bun.file(join(ROOT, path))
      .text()
      .catch(() => "");
    if (committed !== contents) {
      stale.push(path);
    }
  }
  return stale.sort();
};

/** Drops a _locales folder for a language Teak no longer translates. */
const removeStrayLocales = (files: Map<string, string>) => {
  const folders = readdirSync(join(ROOT, LOCALES_DIR), {
    withFileTypes: true,
  }).filter((entry) => entry.isDirectory());
  for (const { name } of folders) {
    if (!files.has(`${LOCALES_DIR}/${name}/messages.json`)) {
      rmSync(join(ROOT, LOCALES_DIR, name), { recursive: true });
      console.log(`removed ${LOCALES_DIR}/${name}`);
    }
  }
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  const groups = args.filter((arg) => !arg.startsWith("--"));
  const unknown = groups.filter((group) => !(group in GROUPS));
  if (unknown.length > 0) {
    console.error(
      `Unknown group: ${unknown.join(", ")}. Groups: ${Object.keys(GROUPS).join(", ")}`
    );
    process.exit(2);
  }
  const selected = groups.length > 0 ? (groups as CopyGroup[]) : undefined;
  if (args.includes("--check")) {
    const stale = await staleCopies(selected);
    for (const path of stale) {
      console.error(`stale: ${path}`);
    }
    process.exit(stale.length > 0 ? 1 : 0);
  }
  const files = await renderCopies(selected);
  for (const [path, contents] of files) {
    const current = await Bun.file(join(ROOT, path))
      .text()
      .catch(() => "");
    if (current !== contents) {
      await Bun.write(join(ROOT, path), contents);
      console.log(`wrote ${path}`);
    }
  }
  if (!selected || selected.includes("extension")) {
    removeStrayLocales(files);
  }
}
