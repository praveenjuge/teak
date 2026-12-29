/**
 * The Version Tag workflow's steps (.github/workflows/version-tag.yml):
 *
 *   detect   read the root version, check every manifest is lockstep, and
 *            whether it still needs its release
 *   tag      create the version tag on this commit, or accept one already there
 *   start    dispatch each product's release workflow on the tag, skipping a
 *            product whose run for the tag is green or still going
 */
import { join } from "node:path";
import { Console, Effect, FileSystem, Layer, Schema } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { Gh, gh, ghJson } from "../release/gh.ts";
import { assertLockstep, nextRelease } from "../release/release-version.ts";
import { Actions, env, exec, output, succeeds, summary } from "./actions.ts";

const ROOT = join(import.meta.dir, "../..");
const Manifest = Schema.fromJsonString(
  Schema.Struct({ version: Schema.String })
);

const failure = (error: { readonly message: string }) =>
  new ScriptFailure({ message: error.message });

export const detect = Effect.fn("versionTag.detect")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const { version } = yield* Schema.decodeUnknownEffect(Manifest)(
    yield* fs.readFileString(join(root, "package.json"))
  ).pipe(Effect.mapError(failure));
  yield* output({ version, tag: `v${version}` });
  yield* assertLockstep(root, version).pipe(Effect.mapError(failure));
  yield* Console.log(`All release version sources are lockstep at ${version}.`);
  const changed = yield* needsRelease(root, version);
  yield* output({ changed: String(changed) });
  yield* Console.log(
    changed
      ? `${version} needs its release.`
      : `${version} is already tagged on an earlier commit; no release tag is needed.`
  );
});

/**
 * Whether this commit releases `version`: no tag has it yet, or the tag is on
 * this commit (a rerun). Compared with the tags, not the commit before, so a
 * push of several commits and a run that never happened can't lose a release.
 */
export const needsRelease = Effect.fn("versionTag.needsRelease")(function* (
  root: string,
  version: string
) {
  const git = (...args: string[]) =>
    exec(["git", ...args], { cwd: root }).pipe(
      Effect.map((text) => text.trim())
    );
  if ((yield* git("tag", "--list", `v${version}`)) !== "") {
    const tagged = yield* git("rev-list", "-n", "1", `v${version}`);
    return tagged === (yield* git("rev-parse", "HEAD"));
  }
  const [latest = ""] = (yield* git(
    "tag",
    "--merged",
    "HEAD",
    "--list",
    "v[0-9]*",
    "--sort=-version:refname"
  )).split("\n");
  yield* Effect.fromResult(nextRelease(latest.slice(1), version)).pipe(
    Effect.mapError(failure)
  );
  return true;
});

export const tag = Effect.fn("versionTag.tag")(function* (root: string) {
  const name = yield* env("TAG_NAME");
  const sha = yield* env("GITHUB_SHA");
  const exists =
    (yield* succeeds(["git", "rev-parse", name], { cwd: root })) ||
    (yield* (yield* Gh).run(["release", "view", name])).status === 0;
  if (exists) {
    const commit = (yield* exec(["git", "rev-list", "-n", "1", name], {
      cwd: root,
    })).trim();
    if (commit !== sha) {
      return yield* new ScriptFailure({
        message: `${name} points to ${commit}, expected ${sha}.`,
      });
    }
    yield* Console.log(`${name} already exists at the expected commit.`);
    yield* output({
      created: "false",
      release_ready: "true",
      tag_commit: commit,
    });
    return;
  }
  yield* exec(["git", "tag", name], { cwd: root });
  yield* exec(["git", "push", "origin", name], { cwd: root });
  yield* output({ created: "true", release_ready: "true", tag_commit: sha });
});

/** Each product's release workflow. Apple's runs share one workflow, so its run is told apart by title. */
export const PRODUCTS = (version: string) =>
  [
    { name: "SDK, CLI and MCP Registry", workflow: "npm-release.yml" },
    { name: "Extension", workflow: "extension-release.yml" },
    { name: "Android", workflow: "android-release.yml" },
    {
      name: "Apple",
      workflow: "apple-release.yml",
      title: `Apple iOS ${version} (release)`,
      inputs: { version, platforms: "ios", dry_run: "false" },
    },
  ] as const satisfies readonly {
    name: string;
    workflow: string;
    title?: string;
    inputs?: Record<string, string>;
  }[];

const Runs = Schema.Struct({
  workflow_runs: Schema.Array(
    Schema.Struct({
      conclusion: Schema.NullOr(Schema.String),
      display_title: Schema.String,
      html_url: Schema.String,
      status: Schema.String,
    })
  ),
});

export const keptRun = (
  runs: typeof Runs.Type,
  title: string | undefined
): string | undefined =>
  runs.workflow_runs.find(
    (run) =>
      (title === undefined || run.display_title === title) &&
      (run.status !== "completed" || run.conclusion === "success")
  )?.html_url;

export const start = Effect.fn("versionTag.start")(function* () {
  const repository = yield* env("GITHUB_REPOSITORY");
  const tagName = yield* env("TAG_NAME");
  const commit = yield* env("TAG_COMMIT");
  const version = yield* env("VERSION");
  yield* summary(`### Release ${tagName}`);
  for (const product of PRODUCTS(version)) {
    const runs = yield* ghJson(
      [
        "api",
        `repos/${repository}/actions/workflows/${product.workflow}/runs?head_sha=${commit}&per_page=100`,
      ],
      Runs,
      '{"workflow_runs":[]}'
    ).pipe(Effect.mapError(failure));
    const kept = keptRun(runs, "title" in product ? product.title : undefined);
    if (kept) {
      yield* summary(`- ${product.name}: already running or done, ${kept}`);
      continue;
    }
    yield* gh([
      "workflow",
      "run",
      product.workflow,
      "--repo",
      repository,
      "--ref",
      tagName,
      ...("inputs" in product
        ? Object.entries(product.inputs).flatMap(([key, value]) => [
            "-f",
            `${key}=${value}`,
          ])
        : []),
    ]).pipe(Effect.mapError(failure));
    yield* summary(
      `- ${product.name}: started, https://github.com/${repository}/actions/workflows/${product.workflow}`
    );
  }
});

const USAGE = "Usage: bun scripts/ci/version-tag.ts detect | tag | start";

export const main = (args: readonly string[]) =>
  Effect.gen(function* () {
    switch (args[0]) {
      case "detect":
        return yield* detect(ROOT);
      case "tag":
        return yield* tag(ROOT);
      case "start":
        return yield* start();
      default:
        return yield* new ScriptFailure({ message: USAGE });
    }
  }).pipe(Effect.provide(Layer.mergeAll(Actions.layer, Gh.layer)));

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
