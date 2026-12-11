/**
 * Unit Tests on main: the newest commit whose Unit Tests run passed, so the
 * path filter also counts the changes of runs a newer push cancelled. Sets
 * the `sha` output only when that commit is an ancestor of HEAD; empty means
 * the push's own commits, as before.
 */
import { join } from "node:path";
import { Console, Effect, Layer, Option, Schema } from "effect";
import { runScript } from "../lib/runtime.ts";
import { Gh, ghJson } from "../release/gh.ts";
import { Actions, env, output, succeeds } from "./actions.ts";

const ROOT = join(import.meta.dir, "../..");

const Runs = Schema.Struct({
  workflow_runs: Schema.Array(Schema.Struct({ head_sha: Schema.String })),
});

export const lastPassingCommit = Effect.fn("lastPassingCommit")(function* (
  root: string
) {
  const repository = yield* env("GITHUB_REPOSITORY");
  const sha = yield* ghJson(
    [
      "api",
      `repos/${repository}/actions/workflows/unit-tests.yml/runs?branch=main&event=push&status=success&per_page=1`,
    ],
    Runs,
    '{"workflow_runs":[]}'
  ).pipe(
    Effect.map((runs) => Option.fromNullishOr(runs.workflow_runs[0]?.head_sha)),
    // No answer from the API means the push's own commits, as before.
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
    lastPassingCommit(ROOT).pipe(
      Effect.provide(Layer.mergeAll(Actions.layer, Gh.layer))
    )
  );
}
