/**
 * How long each Chromium spec file took lately, from the reports that the last
 * passing E2E runs on main uploaded. Sets the `timings` output, a JSON object
 * of seconds per file, which e2e/src/config/shards.ts splits the shards by.
 *
 *   bun scripts/ci/spec-timings.ts
 */
import { Console, Effect, FileSystem, Layer, Schema } from "effect";
import { runScript } from "../lib/runtime.ts";
import { Gh, gh, ghJson } from "../release/gh.ts";
import { Actions, env, output } from "./actions.ts";

/** One run is noisy, and a run may hold only some of the specs. */
const RUNS = 3;

const Artifacts = Schema.Struct({
  artifacts: Schema.Array(
    Schema.Struct({
      expired: Schema.Boolean,
      workflow_run: Schema.Struct({ id: Schema.Number }),
    })
  ),
});

const Runs = Schema.Struct({
  workflow_runs: Schema.Array(Schema.Struct({ id: Schema.Number })),
});

const Timed = Schema.Array(
  Schema.Struct({
    attempts: Schema.Array(Schema.Struct({ durationMs: Schema.Number })),
    file: Schema.String,
  })
);

// A test in a serial group has no attempts of its own; the group has them.
const Report = Schema.fromJsonString(
  Schema.Struct({
    run: Schema.Struct({ results: Timed, serialGroups: Timed }),
  })
);
type Report = typeof Report.Type;

/** Seconds per spec file in one run, counting only last attempts. */
export const fileSeconds = (
  reports: readonly Report[]
): Map<string, number> => {
  const seconds = new Map<string, number>();
  for (const { attempts, file } of reports.flatMap(({ run }) => [
    ...run.results,
    ...run.serialGroups,
  ])) {
    const last = attempts.at(-1)?.durationMs ?? 0;
    seconds.set(file, (seconds.get(file) ?? 0) + last / 1000);
  }
  return seconds;
};

/** Each file's average over the runs that had it. */
export const averageSeconds = (
  runs: readonly ReadonlyMap<string, number>[]
): Record<string, number> => {
  const files = [...new Set(runs.flatMap((run) => [...run.keys()]))].sort();
  return Object.fromEntries(
    files.map((file) => {
      const known = runs.flatMap((run) => run.get(file) ?? []);
      const mean = known.reduce((sum, s) => sum + s, 0) / known.length;
      return [file, Math.round(mean * 10) / 10];
    })
  );
};

const runSeconds = Effect.fn("runSeconds")(function* (
  repository: string,
  run: number
) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped();
  yield* gh([
    "run",
    "download",
    String(run),
    "--repo",
    repository,
    "--pattern",
    "e2e-pr-shard-*",
    "--dir",
    dir,
  ]);
  const files = yield* fs.readDirectory(dir, { recursive: true });
  const reports = yield* Effect.forEach(
    files.filter((file) => file.endsWith("chromium/report.json")),
    (file) =>
      fs
        .readFileString(`${dir}/${file}`)
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Report)))
  );
  return fileSeconds(reports);
}, Effect.scoped);

export const specTimings = Effect.fn("specTimings")(function* () {
  const repository = yield* env("GITHUB_REPOSITORY");
  const [{ artifacts }, { workflow_runs }] = yield* Effect.all(
    [
      ghJson(
        [
          "api",
          `repos/${repository}/actions/artifacts?name=e2e-pr-shard-1&per_page=50`,
        ],
        Artifacts,
        '{"artifacts":[]}'
      ),
      ghJson(
        [
          "api",
          `repos/${repository}/actions/workflows/e2e.yml/runs?branch=main&event=push&status=success&per_page=50`,
        ],
        Runs,
        '{"workflow_runs":[]}'
      ),
    ],
    { concurrency: "unbounded" }
  );
  // A run whose change needed no E2E passes without a report.
  const reported = new Set(
    artifacts
      .filter(({ expired }) => !expired)
      .map(({ workflow_run }) => workflow_run.id)
  );
  const runs = workflow_runs
    .map(({ id }) => id)
    .filter((id) => reported.has(id))
    .slice(0, RUNS);
  const timings = averageSeconds(
    yield* Effect.forEach(runs, (run) => runSeconds(repository, run), {
      concurrency: "unbounded",
    })
  );
  yield* Console.log(
    `Timed ${Object.keys(timings).length} spec files from runs ${runs.join(", ") || "(none)"}`
  );
  yield* output({ timings: JSON.stringify(timings) });
});

if (import.meta.main) {
  runScript(
    specTimings().pipe(Effect.provide(Layer.mergeAll(Actions.layer, Gh.layer)))
  );
}
