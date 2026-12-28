/**
 * Which E2E suites and Chromium specs a change needs, from the files between
 * the given commit and HEAD. Anything no rule knows runs every spec, and so
 * does E2E's daily run, which catches what these rules miss. Outputs:
 * - `e2e`: whether any suite runs.
 * - `specs`: a JSON array of spec files, empty for every one.
 * - `shards`: a JSON array of shard numbers, `[]` when no spec runs.
 *
 *   E2E_TIMINGS=… bun scripts/ci/affected-specs.ts [base commit]
 */
import { join } from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { runScript } from "../lib/runtime.ts";
import { Actions, exec, optionalEnv, output } from "./actions.ts";

const ROOT = join(import.meta.dir, "../..");
const SPEC_FOLDERS = ["journey", "web", "matrix"];

/** A Chromium spec: its path in `e2e/` and its text. */
export interface Spec {
  readonly file: string;
  readonly text: string;
}

/**
 * What one changed file needs: every spec, nothing at all, or the specs
 * `needs` picks. Even with none picked the other suites run.
 */
type Reach = "all" | "nothing" | ((spec: Spec) => boolean);

const named =
  (...names: string[]) =>
  ({ file }: Spec) =>
    names.some((name) => file.includes(name));

/** It opens the web app, unlike the API, MCP and CLI journeys. */
const opensTheApp = ({ text }: Spec) =>
  /\bgotoApp\b|\.goto\(|\bcreateAccount\(|\bscreen\b/.test(text);

/** Runs with any change to the web app. */
const core = named("02-web-journey", "08-a11y", "journey-lite");

/**
 * Web folders that show only where `importedBy` uses them, so a change there
 * needs only the specs that mention what's in them. affected-specs.test.ts
 * fails when another file imports one.
 */
export const LEAVES: Readonly<
  Record<string, { importedBy: readonly string[]; mentions: RegExp }>
> = {
  "command-palette": {
    importedBy: ["components/shortcuts/LibraryShortcuts.ts"],
    mentions: /palette|\+k\b/i,
  },
  "open-link": {
    importedBy: ["screens/OpenLinkScreen.ts"],
    mentions: /open-?link|\/open\b/i,
  },
  pinned: {
    importedBy: ["components/library/LibraryBody.ts"],
    mentions: /\bpin/i,
  },
  revisit: {
    importedBy: ["lib/libraryPage/screen.ts", "screens/LibraryScreen.ts"],
    mentions: /revisit|shuffle/i,
  },
  settings: {
    importedBy: [
      "app/pages.ts",
      "app/settingsPages.ts",
      "components/app-shell/PathPageSkeleton.ts",
      "screens/SettingsScreen.ts",
    ],
    mentions: /settings/i,
  },
  tags: {
    importedBy: [
      "components/selection/BulkTagsDialog.ts",
      "screens/LibraryScreen.ts",
      "screens/TagsScreen.ts",
      "screens/TagsView.ts",
    ],
    mentions: /\btags?\b/i,
  },
};

const leaf: Reach = () => false;

/** The first rule that matches a path decides. */
const RULES: readonly (readonly [RegExp, Reach])[] = [
  [/^e2e\/(src\/(docs|production)\/|e2e\.(docs|production)\.)/, "nothing"],
  [/^e2e\/src\/(auth-runtime|extension|extension-live)\//, leaf],
  [/^e2e\//, "all"],
  [/\.mdx?$|^\.agents\/|^apps\/(android|apple)\//, "nothing"],
  [/\/__tests__\/|\.test\.ts$/, "nothing"],
  [/^\.github\/(workflows\/e2e\.yml|actions\/(e2e-suite|setup-bun)\/)/, "all"],
  [/^(\.github|\.githooks)\/|^(\.git[a-z-]*|skills-lock\.json)$/, "nothing"],
  [/^scripts\/(ci|release|repo|screenshots)\//, "nothing"],
  [/^scripts\/seed\//, named("23-seed-")],
  [/^apps\/cli\//, named("04-cli")],
  [/^apps\/raycast\//, named("20-raycast-claude")],
  [/^apps\/extension\//, leaf],
  [/^apps\/docs\/public\//, opensTheApp],
  [/^apps\/docs\//, leaf],
  [/^apps\/web\//, opensTheApp],
];

const reachOf = (path: string): Reach => {
  const spec = /^e2e\/(src\/(?:journey|web|matrix)\/.+\.e2e\.ts)$/.exec(path);
  if (spec) {
    return ({ file }) => file === spec[1];
  }
  const folder = /^apps\/web\/src\/components\/([^/]+)\//.exec(path)?.[1];
  const mentions = folder && LEAVES[folder]?.mentions;
  if (mentions && !/\/__tests__\/|\.test\.ts$/.test(path)) {
    return (each) =>
      core(each) || (opensTheApp(each) && mentions.test(each.text));
  }
  return RULES.find(([pattern]) => pattern.test(path))?.[1] ?? "all";
};

/** The specs a change needs, `all`, or `nothing` when no suite does. */
export const affectedSpecs = (
  changed: readonly string[],
  specs: readonly Spec[]
): "all" | "nothing" | string[] => {
  const reaches = changed.map(reachOf);
  if (reaches.includes("all")) {
    return "all";
  }
  if (reaches.every((reach) => reach === "nothing")) {
    return "nothing";
  }
  return specs
    .filter((spec) =>
      reaches.some((reach) => typeof reach === "function" && reach(spec))
    )
    .map(({ file }) => file);
};

const MAX_SHARDS = 6;
/** What a shard's three workers get through in under a minute. */
const SHARD_SECONDS = 150;
const UNKNOWN_SECONDS = 15;

/** Enough shards for these specs, and never one with nothing to run. */
export const shardsFor = (
  files: readonly string[],
  timings: Readonly<Record<string, number>>
): number[] => {
  const seconds = files.reduce(
    (sum, file) => sum + (timings[file] ?? UNKNOWN_SECONDS),
    0
  );
  const total = Math.min(
    MAX_SHARDS,
    files.length,
    Math.ceil(seconds / SHARD_SECONDS)
  );
  return Array.from({ length: total }, (_, index) => index + 1);
};

export const readSpecs = Effect.fn("readSpecs")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const files = (yield* Effect.forEach(SPEC_FOLDERS, (folder) =>
    fs
      .readDirectory(join(root, "e2e/src", folder))
      .pipe(Effect.map((names) => names.map((name) => `src/${folder}/${name}`)))
  ))
    .flat()
    .filter((file) => file.endsWith(".e2e.ts"));
  return yield* Effect.forEach(files, (file) =>
    fs
      .readFileString(join(root, "e2e", file))
      .pipe(Effect.map((text): Spec => ({ file, text })))
  );
});

const main = Effect.gen(function* () {
  const [, , base] = process.argv;
  const specs = yield* readSpecs(ROOT);
  // A renamed file counts at its old place too.
  const changed = base
    ? yield* exec(
        ["git", "diff", "--name-only", "--no-renames", base, "HEAD"],
        {
          cwd: ROOT,
        }
      ).pipe(
        Effect.map((names) => names.split("\n").filter(Boolean)),
        Effect.orElseSucceed(() => undefined)
      )
    : undefined;
  const affected = changed ? affectedSpecs(changed, specs) : "all";
  const timings = JSON.parse(
    (yield* optionalEnv("E2E_TIMINGS")) ?? "{}"
  ) as Record<string, number>;
  const every = specs.map(({ file }) => file);
  const files = Array.isArray(affected)
    ? affected
    : every.filter(() => affected === "all");
  yield* Console.log(
    affected === "all"
      ? "Every spec"
      : `${files.length} of ${specs.length} specs\n${files.join("\n")}`
  );
  yield* output({
    e2e: String(affected !== "nothing"),
    shards: JSON.stringify(shardsFor(files, timings)),
    specs: affected === "all" ? "" : JSON.stringify(files),
  });
});

if (import.meta.main) {
  runScript(main.pipe(Effect.provide(Actions.layer)));
}
