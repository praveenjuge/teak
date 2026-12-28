#!/usr/bin/env bun
/**
 * Writes every file Teak generates from another workspace's source. Two
 * groups are committed and checked by generated-copies.test.ts: Raycast's
 * done verbs and card link reader (Raycast ships outside the monorepo and
 * pins a published teak-sdk) and the self-host Wrangler config self-hosters
 * deploy. The rest are git-ignored, written by `bun install` and before
 * every typecheck, test and build (run-tasks.ts): the extension's theme tokens
 * and manifest strings.
 *
 *   bun run generate                  # write every group
 *   bun run generate -- --check       # list stale committed copies, exit 1 if any
 *   bun run generate -- extension     # only one group
 */
import { dirname, join } from "node:path";
import { Console, Data, Effect, FileSystem, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  renderSelfHostWrangler,
  SELF_HOST_WRANGLER_PATH,
} from "../cloudflare/self-host-wrangler.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { renderExtensionLocales } from "./extension-locales.ts";
import {
  EXTENSION_RESET_PATH,
  EXTENSION_THEME_PATH,
  renderExtensionReset,
  renderExtensionTheme,
} from "./extension-theme.ts";
import {
  renderTeakCardLinks,
  TEAK_CARD_LINKS_PATH,
} from "./raycast-card-links.ts";
import { RAYCAST_TABLES_PATH, renderRaycastTables } from "./raycast-tables.ts";

const ROOT = join(import.meta.dir, "../..");

export class FormatFailed extends Data.TaggedError("FormatFailed")<{
  readonly message: string;
}> {}

/** Formats a file the way `bun run check` expects it, by its path. */
const formatted = Effect.fnUntraced(function* (path: string, contents: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make(
      process.execPath,
      ["fmt", "--no-script", `--stdin-filepath=${path}`],
      {
        cwd: ROOT,
        stdin: Stream.make(new TextEncoder().encode(contents)),
      }
    )
  );
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(handle.stdout)),
      Stream.mkString(Stream.decodeText(handle.stderr)),
      handle.exitCode,
    ],
    { concurrency: "unbounded" }
  );
  if (exitCode !== 0) {
    return yield* new FormatFailed({
      message: `bun fmt couldn't format ${path}: ${stderr}`,
    });
  }
  return stdout;
}, Effect.scoped);

const GROUPS = {
  extension: Effect.fnUntraced(function* () {
    const files = yield* renderExtensionLocales();
    files.set(EXTENSION_THEME_PATH, yield* renderExtensionTheme());
    files.set(EXTENSION_RESET_PATH, yield* renderExtensionReset());
    return files;
  }),
  // Raycast's `ray lint` checks Prettier's formatting; the renderers apply it.
  raycast: Effect.fnUntraced(function* () {
    return new Map([
      [TEAK_CARD_LINKS_PATH, yield* renderTeakCardLinks()],
      [RAYCAST_TABLES_PATH, renderRaycastTables()],
    ]);
  }),
  "self-host": Effect.fnUntraced(function* () {
    return new Map([
      [SELF_HOST_WRANGLER_PATH, yield* renderSelfHostWrangler()],
    ]);
  }),
};

export type CopyGroup = keyof typeof GROUPS;

const isGroup = (name: string): name is CopyGroup => name in GROUPS;

export const COMMITTED_GROUPS = [
  "raycast",
  "self-host",
] as const satisfies readonly CopyGroup[];

const LOCALES_DIR = "apps/extension/public/_locales";

export const renderCopies = Effect.fn("renderCopies")(function* (
  groups: readonly CopyGroup[] = Object.keys(GROUPS).filter(isGroup)
) {
  const files = new Map<string, string>();
  for (const group of groups) {
    for (const [path, contents] of yield* GROUPS[group]()) {
      // `bun fmt` skips git-ignored paths; Raycast's renderers apply Prettier.
      files.set(
        path,
        group === "self-host" ? yield* formatted(path, contents) : contents
      );
    }
  }
  return files;
});

const readCurrent = (path: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.readFileString(join(ROOT, path))),
    Effect.orElseSucceed(() => "")
  );

export const staleCopies = Effect.fn("staleCopies")(function* (
  groups: readonly CopyGroup[] = COMMITTED_GROUPS
) {
  const stale: string[] = [];
  for (const [path, contents] of yield* renderCopies(groups)) {
    if ((yield* readCurrent(path)) !== contents) {
      stale.push(path);
    }
  }
  return stale.sort();
});

const removeStrayLocales = Effect.fnUntraced(function* (
  files: Map<string, string>
) {
  const fs = yield* FileSystem.FileSystem;
  for (const entry of yield* fs.glob("*/", { root: join(ROOT, LOCALES_DIR) })) {
    const name = entry.replace(/\/$/, "");
    if (!files.has(`${LOCALES_DIR}/${name}/messages.json`)) {
      yield* fs.remove(join(ROOT, LOCALES_DIR, name), { recursive: true });
      yield* Console.log(`removed ${LOCALES_DIR}/${name}`);
    }
  }
});

const main = Effect.fn("generatedCopies")(function* (args: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const names = args.filter((arg) => !arg.startsWith("--"));
  const unknown = names.filter((name) => !isGroup(name));
  if (unknown.length > 0) {
    return yield* new ScriptFailure({
      code: 2,
      message: `Unknown group: ${unknown.join(", ")}. Groups: ${Object.keys(GROUPS).join(", ")}`,
    });
  }
  const selected = names.length > 0 ? names.filter(isGroup) : undefined;
  if (args.includes("--check")) {
    const stale = yield* staleCopies(selected);
    for (const path of stale) {
      yield* Console.error(`stale: ${path}`);
    }
    return stale.length > 0 ? 1 : 0;
  }
  const files = yield* renderCopies(selected);
  for (const [path, contents] of files) {
    if ((yield* readCurrent(path)) !== contents) {
      // A fresh clone has no git-ignored output folders (public/_locales) yet.
      yield* fs.makeDirectory(dirname(join(ROOT, path)), { recursive: true });
      yield* fs.writeFileString(join(ROOT, path), contents);
      yield* Console.log(`wrote ${path}`);
    }
  }
  if (!selected || selected.includes("extension")) {
    yield* removeStrayLocales(files);
  }
  return 0;
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
