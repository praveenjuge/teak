#!/usr/bin/env bun
/**
 * Writes every file Teak copies from one workspace into another that can't
 * import it: the extension's theme tokens and manifest strings, Raycast's
 * tables and card link reader (Raycast builds outside the monorepo), the
 * public API's types for the web app, and the self-host Wrangler config. generated-copies.test.ts fails when a committed
 * copy drifts from its source.
 *
 *   bun run generate                  # write every copy
 *   bun run generate -- --check       # list stale copies, exit 1 if any
 *   bun run generate -- extension     # only one group
 */
import { readdirSync } from "node:fs";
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

/** Every generated file, by path from the repository root, as it should read. */
export const renderCopies = async (
  groups: readonly CopyGroup[] = Object.keys(GROUPS) as CopyGroup[]
): Promise<Map<string, string>> => {
  const files = new Map<string, string>();
  for (const group of groups) {
    for (const [path, contents] of await GROUPS[group]()) {
      files.set(path, group === "raycast" ? contents : biome(path, contents));
    }
  }
  return files;
};

/** Generated files whose committed text differs, plus strays in generated folders. */
export const staleCopies = async (
  groups?: readonly CopyGroup[]
): Promise<string[]> => {
  const files = await renderCopies(groups);
  const stale: string[] = [];
  for (const [path, contents] of files) {
    const committed = await Bun.file(join(ROOT, path))
      .text()
      .catch(() => "");
    if (committed !== contents) {
      stale.push(path);
    }
  }
  // No _locales folder for a language Teak doesn't translate.
  if (!groups || groups.includes("extension")) {
    for (const folder of readdirSync(
      join(ROOT, "apps/extension/public/_locales")
    )) {
      const path = `apps/extension/public/_locales/${folder}/messages.json`;
      if (!files.has(path)) {
        stale.push(path);
      }
    }
  }
  return stale.sort();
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
  for (const [path, contents] of await renderCopies(selected)) {
    const current = await Bun.file(join(ROOT, path))
      .text()
      .catch(() => "");
    if (current !== contents) {
      await Bun.write(join(ROOT, path), contents);
      console.log(`wrote ${path}`);
    }
  }
}
