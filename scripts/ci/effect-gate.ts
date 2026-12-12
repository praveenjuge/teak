/**
 * The "100% Effect" gate: counts the Promise-style code left in each
 * workspace and fails when any count rises above the committed baseline
 * (effect-gate.json), so the numbers only go down.
 *
 *   bun scripts/ci/effect-gate.ts            check against the baseline
 *   bun scripts/ci/effect-gate.ts --update   lower the baseline to today's counts
 *   bun scripts/ci/effect-gate.ts --files apps/web   list the files behind a workspace's counts
 *
 * What counts, in non-test TypeScript a workspace ships or runs (and the
 * frontmatter of Astro components):
 * - async: functions declared `async`
 * - newPromise: `new Promise(...)`
 * - promiseApi: `Promise.all/allSettled/race/any/resolve/reject/withResolvers(...)`
 * - thenChain: `.then(...)` chains
 * - tryCatch: `try { } catch / finally` statements
 * - fetch: calls to the global `fetch`
 *
 * A boundary that has to stay Promise code (a callback a browser page runs,
 * a platform handler that must return a Promise) says so with
 * `// biome-ignore lint/plugin/no-promise-code: <why>` on the line above;
 * the gate doesn't count it, and Biome doesn't flag it.
 *
 * Workspaces with no count left are held at zero by Biome too
 * (scripts/lint/no-promise-code.grit, listed in biome.jsonc), so the editor
 * flags a regression before CI does. The gate fails until a newly clean
 * workspace is on that list.
 */
import { join, relative } from "node:path";
import { Console, Effect, FileSystem, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import ts from "typescript";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { decodedWith, readJsonc } from "../repo/files.ts";
import { workspaceDirectories } from "../repo/workspaces.ts";

export const KINDS = [
  "async",
  "newPromise",
  "promiseApi",
  "thenChain",
  "tryCatch",
  "fetch",
] as const;
export type Kind = (typeof KINDS)[number];
export type Counts = Record<Kind, number>;

const ROOT = join(import.meta.dir, "../..");
export const BASELINE_PATH = "scripts/ci/effect-gate.json";
/** Code outside every workspace, such as root config files. */
export const ROOT_WORKSPACE = ".";

const Baseline = Schema.Record(
  Schema.String,
  Schema.Struct({
    async: Schema.Number,
    newPromise: Schema.Number,
    promiseApi: Schema.Number,
    thenChain: Schema.Number,
    tryCatch: Schema.Number,
    fetch: Schema.Number,
  })
);
export type Baseline = typeof Baseline.Type;

const PROMISE_API = new Set([
  "all",
  "allSettled",
  "any",
  "race",
  "reject",
  "resolve",
  "try",
  "withResolvers",
]);
const GLOBAL_OBJECTS = new Set(["globalThis", "self", "window"]);

const SKIPPED = [
  /(^|\/)__tests__\//,
  /(^|\/)__mocks__\//,
  /(^|\/)_generated\//,
  /(^|\/)node_modules\//,
  /(^|\/)dist\//,
  /\.(test|spec|e2e|test-utils)\.[cm]?tsx?$/,
  /\.d\.[cm]?ts$/,
  /(^|\/)test-utils\.tsx?$/,
  /(^|\/)testing\//,
];

/** Whether a tracked file is source the gate counts, not a test or declaration. */
export const counted = (path: string): boolean =>
  /\.([cm]?tsx?|astro)$/.test(path) &&
  !SKIPPED.some((pattern) => pattern.test(path));

export const zero = (): Counts => ({
  async: 0,
  newPromise: 0,
  promiseApi: 0,
  thenChain: 0,
  tryCatch: 0,
  fetch: 0,
});

const isAsync = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node) ?? []).some(
    (modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword
  );

const isGlobalFetch = (callee: ts.Expression): boolean =>
  (ts.isIdentifier(callee) && callee.text === "fetch") ||
  (ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "fetch" &&
    ts.isIdentifier(callee.expression) &&
    GLOBAL_OBJECTS.has(callee.expression.text));

export const ALLOW = "biome-ignore lint/plugin/no-promise-code";
const ALLOW_START = "biome-ignore-start lint/plugin/no-promise-code";
const ALLOW_END = "biome-ignore-end lint/plugin/no-promise-code";

/**
 * The lines Biome's suppressions cover: the line after a `biome-ignore`, and
 * every line between a `biome-ignore-start` and its `biome-ignore-end`.
 */
export const allowedLines = (lines: readonly string[]): Set<number> => {
  const allowed = new Set<number>();
  let inRange = false;
  for (const [index, line] of lines.entries()) {
    if (line.includes(ALLOW_START)) {
      inRange = true;
    } else if (line.includes(ALLOW_END)) {
      inRange = false;
    } else if (inRange) {
      allowed.add(index);
    } else if (line.includes(ALLOW)) {
      allowed.add(index + 1);
    }
  }
  return allowed;
};

/**
 * An Astro component's frontmatter, the TypeScript between its `---` fences,
 * with the template blanked so line numbers stay put.
 */
export const astroFrontmatter = (source: string): string => {
  const lines = source.split("\n");
  const end = lines[0]?.trim() === "---" ? lines.indexOf("---", 1) : -1;
  return lines
    .map((line, index) => (index > 0 && index < end ? line : ""))
    .join("\n");
};

/** The Promise-style code in one file's source. */
export const countSource = (path: string, text: string): Counts => {
  const counts = zero();
  const source = path.endsWith(".astro") ? astroFrontmatter(text) : text;
  const lines = source.split("\n");
  const allowed = allowedLines(lines);
  const file = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    false,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const visit = (node: ts.Node): void => {
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
    if (allowed.has(line)) {
      ts.forEachChild(node, visit);
      return;
    }
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node)) &&
      isAsync(node)
    ) {
      counts.async++;
    } else if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Promise"
    ) {
      counts.newPromise++;
    } else if (ts.isTryStatement(node)) {
      counts.tryCatch++;
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (isGlobalFetch(callee)) {
        counts.fetch++;
      } else if (ts.isPropertyAccessExpression(callee)) {
        if (callee.name.text === "then") {
          counts.thenChain++;
        } else if (
          ts.isIdentifier(callee.expression) &&
          callee.expression.text === "Promise" &&
          PROMISE_API.has(callee.name.text)
        ) {
          counts.promiseApi++;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return counts;
};

export const add = (into: Counts, from: Counts): Counts => {
  for (const kind of KINDS) {
    into[kind] += from[kind];
  }
  return into;
};

export const total = (counts: Counts): number =>
  KINDS.reduce((sum, kind) => sum + counts[kind], 0);

/** The workspace a path belongs to: the longest workspace folder it sits in. */
export const workspaceOf =
  (workspaces: readonly string[]) =>
  (path: string): string =>
    workspaces
      .filter((workspace) => path.startsWith(`${workspace}/`))
      .sort((a, b) => b.length - a.length)[0] ?? ROOT_WORKSPACE;

export interface Scan {
  readonly byFile: ReadonlyMap<string, Counts>;
  readonly byWorkspace: Record<string, Counts>;
}

const trackedFiles = Effect.fnUntraced(function* (root: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const lines = yield* spawner.lines(
    ChildProcess.make(
      "git",
      ["ls-files", "--", "*.ts", "*.tsx", "*.mts", "*.cts", "*.astro"],
      {
        cwd: root,
      }
    )
  );
  return lines.filter(counted);
});

/** Counts every tracked source file under `root`, grouped by workspace. */
export const scan = Effect.fn("effectGate.scan")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const workspaces = workspaceDirectories(root);
  const belongsTo = workspaceOf(workspaces);
  const byFile = new Map<string, Counts>();
  const byWorkspace: Record<string, Counts> = {};
  for (const workspace of [...workspaces, ROOT_WORKSPACE]) {
    byWorkspace[workspace] = zero();
  }
  const files = yield* trackedFiles(root);
  const sources = yield* Effect.forEach(
    files,
    (path) =>
      fs.readFileString(join(root, path)).pipe(
        // A tracked file deleted in the working tree has nothing to count.
        Effect.catchTag("PlatformError", () => Effect.succeed(""))
      ),
    { concurrency: 32 }
  );
  files.forEach((path, index) => {
    const counts = countSource(path, sources[index] ?? "");
    if (total(counts) > 0) {
      byFile.set(path, counts);
    }
    add(byWorkspace[belongsTo(path)] ?? zero(), counts);
  });
  return { byFile, byWorkspace } satisfies Scan;
});

export interface Rise {
  readonly baseline: number;
  readonly kind: Kind;
  readonly now: number;
  readonly workspace: string;
}

/** Every count that went up from the baseline. A new workspace starts at 0. */
export const rises = (
  baseline: Baseline,
  current: Record<string, Counts>
): Rise[] =>
  Object.entries(current).flatMap(([workspace, counts]) =>
    KINDS.flatMap((kind) => {
      const before = baseline[workspace]?.[kind] ?? 0;
      return counts[kind] > before
        ? [{ workspace, kind, baseline: before, now: counts[kind] }]
        : [];
    })
  );

/** Whether any count is below the baseline, so the baseline can be lowered. */
export const canLower = (
  baseline: Baseline,
  current: Record<string, Counts>
): boolean =>
  Object.entries(baseline).some(([workspace, before]) =>
    KINDS.some((kind) => (current[workspace]?.[kind] ?? 0) < before[kind])
  );

/** Workspaces with nothing left, which Biome holds at zero. */
export const clean = (current: Record<string, Counts>): string[] =>
  Object.entries(current)
    .filter(([, counts]) => total(counts) === 0)
    .map(([workspace]) => workspace)
    .sort();

const pad = (text: string, width: number) => text.padEnd(width);

export const table = (current: Record<string, Counts>): string => {
  const rows = Object.entries(current)
    .filter(([, counts]) => total(counts) > 0)
    .sort(([, a], [, b]) => total(b) - total(a));
  const sum = rows.reduce((all, [, counts]) => add(all, counts), zero());
  const header = ["workspace", ...KINDS, "total"];
  const lines = [
    ...rows.map(([workspace, counts]) => [
      workspace,
      ...KINDS.map((kind) => String(counts[kind])),
      String(total(counts)),
    ]),
    ["all", ...KINDS.map((kind) => String(sum[kind])), String(total(sum))],
  ];
  const widths = header.map((title, column) =>
    Math.max(title.length, ...lines.map((line) => line[column]?.length ?? 0))
  );
  return [header, ...lines]
    .map((line) =>
      line.map((cell, column) => pad(cell, widths[column] ?? 0)).join("  ")
    )
    .join("\n")
    .concat(
      `\nClean (held at zero by Biome): ${clean(current).join(", ") || "none"}`
    );
};

const markdown = (current: Record<string, Counts>, found: Rise[]): string => {
  const rows = Object.entries(current)
    .filter(([, counts]) => total(counts) > 0)
    .sort(([, a], [, b]) => total(b) - total(a))
    .map(
      ([workspace, counts]) =>
        `| ${workspace} | ${KINDS.map((kind) => counts[kind]).join(" | ")} | ${total(counts)} |`
    );
  return [
    "### Promise code left (100% Effect gate)",
    "",
    `| Workspace | ${KINDS.join(" | ")} | Total |`,
    `| --- | ${KINDS.map(() => "---:").join(" | ")} | ---: |`,
    ...rows,
    "",
    found.length > 0
      ? `**${found.length} count(s) rose above the baseline.**`
      : "No count rose above the baseline.",
    "",
  ].join("\n");
};

export const BAN_PLUGIN = "./scripts/lint/no-promise-code.grit";

const BiomeConfig = Schema.Struct({
  plugins: Schema.Array(
    Schema.Union([
      Schema.String,
      Schema.Struct({
        path: Schema.String,
        includes: Schema.optional(Schema.Array(Schema.String)),
      }),
    ])
  ),
});

const rootIncludes = [
  "*.{ts,tsx,mts,cts,astro}",
  ".agents/**",
  "apps/android/scripts/**",
  "apps/apple/scripts/**",
];

/** The workspaces biome.jsonc runs no-promise-code.grit on (`<dir>/**` includes). */
export const bannedWorkspaces = Effect.fnUntraced(function* (root: string) {
  const { plugins } = yield* decodedWith(BiomeConfig)(readJsonc)(
    join(root, "biome.jsonc")
  );
  const plugin = plugins.find(
    (entry) => typeof entry !== "string" && entry.path === BAN_PLUGIN
  );
  const includes = typeof plugin === "object" ? (plugin.includes ?? []) : [];
  const held = includes
    .filter(
      (glob) =>
        !glob.startsWith("!") &&
        glob.endsWith("/**") &&
        !rootIncludes.includes(glob)
    )
    .map((glob) => glob.slice(0, -3));
  if (rootIncludes.every((glob) => includes.includes(glob))) {
    held.push(ROOT_WORKSPACE);
  }
  return held.sort();
});

/** Clean workspaces Biome doesn't hold yet, and held ones that aren't clean. */
export const banDrift = (
  held: readonly string[],
  cleanNow: readonly string[]
) => ({
  missing: cleanNow.filter((workspace) => !held.includes(workspace)),
  unclean: held.filter((workspace) => !cleanNow.includes(workspace)),
});

const readBaseline = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(join(root, BASELINE_PATH));
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Baseline))(
    text
  );
});

const sortedBaseline = (current: Record<string, Counts>): Baseline =>
  Object.fromEntries(
    Object.entries(current)
      .filter(([, counts]) => total(counts) > 0)
      .sort(([a], [b]) => a.localeCompare(b))
  );

export const main = Effect.fn("effectGate")(function* (
  args: readonly string[],
  root = ROOT
) {
  const fs = yield* FileSystem.FileSystem;
  const { byFile, byWorkspace } = yield* scan(root);
  const filesFor = args.indexOf("--files");
  if (filesFor !== -1) {
    const workspace = args[filesFor + 1] ?? ROOT_WORKSPACE;
    const belongsTo = workspaceOf(workspaceDirectories(root));
    const rows = [...byFile]
      .filter(([path]) => belongsTo(path) === workspace)
      .sort(([, a], [, b]) => total(b) - total(a));
    for (const [path, counts] of rows) {
      const parts = KINDS.filter((kind) => counts[kind] > 0).map(
        (kind) => `${kind} ${counts[kind]}`
      );
      yield* Console.log(
        `${String(total(counts)).padStart(4)}  ${relative(".", join(root, path))}  (${parts.join(", ")})`
      );
    }
    return;
  }

  yield* Console.log(table(byWorkspace));
  const baseline = yield* readBaseline(root).pipe(
    Effect.catchTag("PlatformError", () => Effect.succeed(undefined))
  );
  // The first --update starts the baseline at today's counts.
  const found =
    baseline === undefined && args.includes("--update")
      ? []
      : rises(baseline ?? {}, byWorkspace);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    yield* fs.writeFileString(summary, markdown(byWorkspace, found), {
      flag: "a",
    });
  }
  if (found.length > 0) {
    const lines = found.map(
      (rise) =>
        `  ${rise.workspace}: ${rise.kind} ${rise.baseline} -> ${rise.now}`
    );
    return yield* new ScriptFailure({
      message: [
        "",
        "Promise-style code went up. Write it as an Effect instead:",
        ...lines,
        "",
        `List a workspace's files with: bun scripts/ci/effect-gate.ts --files <workspace>`,
        `If a new boundary truly needs it, raise that number in ${BASELINE_PATH} and say why in the commit.`,
      ].join("\n"),
    });
  }
  const drift = banDrift(yield* bannedWorkspaces(root), clean(byWorkspace));
  if (drift.missing.length > 0 || drift.unclean.length > 0) {
    return yield* new ScriptFailure({
      message: [
        "",
        ...drift.missing.map(
          (workspace) =>
            `${workspace} has no Promise code left: add ${workspace === ROOT_WORKSPACE ? rootIncludes.join(", ") : `"${workspace}/**"`} to the includes of ${BAN_PLUGIN} in biome.jsonc so it stays that way.`
        ),
        ...drift.unclean.map(
          (workspace) =>
            `biome.jsonc holds ${workspace} at zero, but the gate counts Promise code there.`
        ),
      ].join("\n"),
    });
  }
  if (args.includes("--update")) {
    yield* fs.writeFileString(
      join(root, BASELINE_PATH),
      `${JSON.stringify(sortedBaseline(byWorkspace), null, 2)}\n`
    );
    yield* Console.log(`\nWrote ${BASELINE_PATH}.`);
  } else if (baseline && canLower(baseline, byWorkspace)) {
    yield* Console.log(
      "\nSome counts are below the baseline. Lock them in with: bun scripts/ci/effect-gate.ts --update"
    );
  }
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
