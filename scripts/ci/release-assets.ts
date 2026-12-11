/**
 * Shared steps of the release workflows: which assets a GitHub Release
 * already has, uploading to it once Version Tag has created it, and checking
 * that the secrets a job needs are set.
 */
import { Effect, Schema } from "effect";
import { ScriptFailure } from "../lib/runtime.ts";
import { Gh, gh } from "../release/gh.ts";
import { waitForRelease } from "../release/github-release.ts";
import { env, optionalEnv } from "./actions.ts";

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

/** Waits for Version Tag's release for the tag, then uploads `files` to it. */
export const uploadAssets = Effect.fn("uploadAssets")(function* (
  files: readonly string[]
) {
  const repository = yield* env("GITHUB_REPOSITORY");
  const tag = yield* env("TAG_NAME");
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
