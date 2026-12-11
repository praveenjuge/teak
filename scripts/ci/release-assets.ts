/**
 * Shared steps of the release workflows: which assets a GitHub Release
 * already has, uploading to it once Version Tag has created it, and checking
 * that the secrets a job needs are set.
 */
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { ScriptFailure } from "../lib/runtime.ts";
import { Gh, gh } from "../release/gh.ts";
import { waitForRelease } from "../release/github-release.ts";
import { env, exec, optionalEnv } from "./actions.ts";

const ROOT = join(import.meta.dir, "../..");

const Assets = Schema.fromJsonString(
  Schema.Struct({
    assets: Schema.Array(Schema.Struct({ name: Schema.String })),
  })
);

/** The asset names on the release for `tag`; none when there's no release yet. */
export const releaseAssets = Effect.fn("releaseAssets")(function* (
  repository: string,
  tag: string
) {
  const answer = yield* (yield* Gh).run([
    "release",
    "view",
    tag,
    "--repo",
    repository,
    "--json",
    "assets",
  ]);
  if (answer.status !== 0) {
    return [] as string[];
  }
  const decoded = yield* Schema.decodeUnknownEffect(Assets)(answer.stdout).pipe(
    Effect.orElseSucceed(() => ({ assets: [] }))
  );
  return decoded.assets.map((asset) => asset.name);
});

/**
 * Waits for Version Tag's release for the tag (TAG_NAME unless given), then
 * uploads `files` to it.
 */
export const uploadAssets = Effect.fn("uploadAssets")(function* (
  files: readonly string[],
  releaseTag?: string
) {
  const repository = yield* env("GITHUB_REPOSITORY");
  const tag = releaseTag ?? (yield* env("TAG_NAME"));
  yield* waitForRelease(repository, tag).pipe(
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
  yield* gh(["release", "upload", tag, ...files, "--clobber"]).pipe(
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
});

/** Fails naming every one of `names` that is unset or empty. */
export const requireSecrets = Effect.fn("requireSecrets")(function* (
  label: string,
  names: readonly string[]
) {
  const missing: string[] = [];
  for (const name of names) {
    if ((yield* optionalEnv(name)) === undefined) {
      missing.push(name);
    }
  }
  if (missing.length > 0) {
    return yield* new ScriptFailure({
      message: `Missing required ${label} secret(s): ${missing.join(" ")}`,
    });
  }
});

/** The version a v* tag names. */
export const tagVersion = env("TAG_NAME").pipe(
  Effect.map((tag) => tag.replace(/^v/, ""))
);

export interface RunRef {
  readonly ref: string;
  readonly refName: string;
  readonly refType: string;
  readonly sha: string;
}

/**
 * Why a run may not release `version` for real, or undefined when it may: a
 * tag must be the version's, and a dispatch must run on its tag or on current
 * main containing it.
 */
export const refusal = (
  version: string,
  run: RunRef,
  dryRun: boolean,
  main: { readonly head: string; readonly containsTag: boolean }
): string | undefined => {
  const tag = `v${version}`;
  if (run.refType === "tag" && run.refName !== tag) {
    return `Tag ${run.refName} does not match version ${version}.`;
  }
  if (dryRun || run.ref === `refs/tags/${tag}`) {
    return;
  }
  if (run.ref === "refs/heads/main") {
    return run.sha === main.head && main.containsTag
      ? undefined
      : `A real release from main must run on current main, which must contain ${tag}.`;
  }
  return `A real release may run only from ${tag} or current main, not ${run.ref}.`;
};

/** The ref and commit this workflow run is on. */
export const currentRun = Effect.all({
  ref: env("GITHUB_REF"),
  refName: env("GITHUB_REF_NAME"),
  refType: env("GITHUB_REF_TYPE"),
  sha: env("GITHUB_SHA"),
});

/** origin/main's head after a fetch, and whether `sha` descends from `tagCommit`. */
export const mainState = Effect.fn("mainState")(function* (
  tagCommit: string,
  sha: string
) {
  yield* exec(["git", "fetch", "--quiet", "origin", "main"], { cwd: ROOT });
  return {
    head: (yield* exec(["git", "rev-parse", "origin/main"], {
      cwd: ROOT,
    })).trim(),
    containsTag: yield* exec(
      ["git", "merge-base", "--is-ancestor", tagCommit, sha],
      { cwd: ROOT }
    ).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
  };
});
