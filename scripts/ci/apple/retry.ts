/**
 * The release's next try after GitHub found no free Mac for its build: it
 * cancels a job no `xcode-27` runner takes in 15 minutes. Nothing was built,
 * so the same release starts again from its tag, up to `MAX_ATTEMPTS`.
 */
import { Console, Effect } from "effect";
import { ScriptFailure } from "../../lib/runtime.ts";
import { gh } from "../../release/gh.ts";
import { env, optionalEnv, summary } from "../actions.ts";

/** About two hours of waiting for a Mac. */
export const MAX_ATTEMPTS = 8;

export const retry = Effect.fn("apple.retry")(function* () {
  const version = yield* env("VERSION");
  const platforms = yield* env("PLATFORMS");
  const attempt = Number(yield* env("ATTEMPT"));
  const notes = yield* optionalEnv("RELEASE_NOTES");
  const failed = (error: { readonly message: string }) =>
    new ScriptFailure({ message: error.message });
  if (!(attempt >= 1 && attempt < MAX_ATTEMPTS)) {
    return yield* new ScriptFailure({
      message: `GitHub had no free Mac in ${MAX_ATTEMPTS} tries. Start the release again from v${version}.`,
    });
  }
  const latest = (yield* gh([
    "release",
    "view",
    "--json",
    "tagName",
    "--jq",
    ".tagName",
  ]).pipe(Effect.mapError(failed))).trim();
  if (latest !== `v${version}`) {
    yield* Console.log(`${latest} replaced v${version}; not trying again.`);
    return;
  }
  yield* gh([
    "workflow",
    "run",
    "apple-release.yml",
    "--ref",
    `v${version}`,
    "-f",
    `version=${version}`,
    "-f",
    `platforms=${platforms}`,
    "-f",
    "dry_run=false",
    "-f",
    `attempt=${attempt + 1}`,
    ...(notes ? ["-f", `release_notes=${notes}`] : []),
  ]).pipe(Effect.mapError(failed));
  yield* summary(
    `- No free Mac: started try ${attempt + 1} of ${MAX_ATTEMPTS}.`
  );
});
