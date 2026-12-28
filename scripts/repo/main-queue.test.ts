import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, layer, test } from "@teak/shared/testing/effectTest";
import { Effect, Schema } from "effect";
import { shardsFor } from "../ci/affected-specs.ts";
import { ScriptServices } from "../lib/runtime.ts";
import { readYaml } from "./files.ts";

const WORKFLOWS = join(import.meta.dir, "../../.github/workflows");

/**
 * The checks where each push to main waits for the one before it, so one job
 * that hangs or waits keeps every later push without an answer.
 */
const QUEUED = ["unit-tests.yml", "e2e.yml"];
const MAX_MINUTES = 20;

const Workflow = Schema.Struct({
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  jobs: Schema.Record(
    Schema.String,
    Schema.Struct({
      if: Schema.optionalKey(Schema.Unknown),
      "runs-on": Schema.String,
      "timeout-minutes": Schema.optionalKey(Schema.Unknown),
    })
  ),
});
type Workflow = typeof Workflow.Type;

/** Why a workflow could keep main's queue waiting. */
export const queueProblems = ({ env = {}, jobs }: Workflow): string[] => [
  ...(Number(env.GIT_HTTP_LOW_SPEED_LIMIT) > 0 &&
  Number(env.GIT_HTTP_LOW_SPEED_TIME) <= 60
    ? []
    : ["a stalled checkout never gives up"]),
  ...Object.entries(jobs)
    // The daily jobs run in a queue of their own.
    .filter(([, job]) => !String(job.if).includes("schedule"))
    .flatMap(([name, job]) => [
      ...(Number(job["timeout-minutes"]) <= MAX_MINUTES
        ? []
        : [`${name} may run for over ${MAX_MINUTES} minutes`]),
      ...(job["runs-on"].startsWith("ubuntu")
        ? []
        : [`${name} waits for a free ${job["runs-on"]} machine`]),
    ]),
];

layer(ScriptServices, { excludeTestServices: true })(
  "checks that queue on main",
  (it) => {
    for (const file of QUEUED) {
      it.effect(`${file} can't hold the queue for long`, () =>
        Effect.gen(function* () {
          const workflow = yield* readYaml(join(WORKFLOWS, file)).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Workflow))
          );
          expect(queueProblems(workflow)).toEqual([]);
        })
      );
    }
  }
);

describe("queueProblems", () => {
  test("reports a stall, a long job and a Mac", () => {
    expect(
      queueProblems({
        jobs: {
          apple: { "runs-on": "xcode-27", "timeout-minutes": 15 },
          daily: {
            if: "github.event_name == 'schedule'",
            "runs-on": "ubuntu-latest",
            "timeout-minutes": 90,
          },
          test: { "runs-on": "ubuntu-latest" },
        },
      })
    ).toEqual([
      "a stalled checkout never gives up",
      "apple waits for a free xcode-27 machine",
      "test may run for over 20 minutes",
    ]);
  });
});

test("E2E starts every shard it splits the specs into", () => {
  const e2e = readFileSync(join(WORKFLOWS, "e2e.yml"), "utf8");
  // As many as there are jobs, however many specs the change needs.
  expect(e2e).toContain(
    // eslint-disable-next-line no-template-curly-in-string -- a GitHub expression
    "E2E_SHARD: ${{ matrix.shard }}/${{ strategy.job-total }}"
  );
  const all = /shards \|\| '(\[.+\])'/.exec(e2e)?.[1] ?? "[]";
  const slow = Object.fromEntries([["a", 1e6]]);
  expect(JSON.parse(all)).toEqual(
    shardsFor(
      Array.from({ length: 99 }, () => "a"),
      slow
    )
  );
});
