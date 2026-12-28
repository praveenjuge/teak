/**
 * The newest commit on main whose run of the given workflow passed, so its
 * path filter also counts the changes of runs that failed or never started.
 * Sets the `sha` output only when that commit is an ancestor of HEAD.
 *
 *   bun scripts/ci/last-passing-commit.ts <workflow file>
 */
import { join } from "node:path";
import { Console, Effect, Layer, Option, Schema } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { Gh, ghJson } from "../release/gh.ts";
import { Actions, env, output, succeeds } from "./actions.ts";

const ROOT = join(import.meta.dir, "../..");

const Runs = Schema.Struct({
  workflow_runs: Schema.Array(Schema.Struct({ head_sha: Schema.String })),
});

export const lastPassingCommit = Effect.fn("lastPassingCommit")(function* (
  root: string,
  workflow: string
) {
  const repository = yield* env("GITHUB_REPOSITORY");
  const sha = yield* ghJson(
    [
      "api",
      `repos/${repository}/actions/workflows/${workflow}/runs?branch=main&event=push&status=success&per_page=1`,
    ],
    Runs,
    '{"workflow_runs":[]}'
  ).pipe(
    Effect.map((runs) => Option.fromNullishOr(runs.workflow_runs[0]?.head_sha)),
    Effect.orElseSucceed(() => Option.none<string>())
  );
  if (Option.isNone(sha)) {
    return;
  }
  if (
    yield* succeeds(["git", "merge-base", "--is-ancestor", sha.value, "HEAD"], {
      cwd: root,
    })
  ) {
    yield* Console.log(`Comparing against ${sha.value}`);
    yield* output({ sha: sha.value });
  }
});

if (import.meta.main) {
  runScript(
    Effect.gen(function* () {
      const workflow = process.argv[2];
      if (!workflow) {
        return yield* new ScriptFailure({
          message: "Usage: last-passing-commit.ts <workflow file>",
        });
      }
      yield* lastPassingCommit(ROOT, workflow);
    }).pipe(Effect.provide(Layer.mergeAll(Actions.layer, Gh.layer)))
  );
}
