import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, layer, test } from "@teak/shared/testing/effectTest";
import { ConfigProvider, Effect, Layer } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import { Gh } from "../release/gh.ts";
import { Actions } from "./actions.ts";
import { averageSeconds, fileSeconds, specTimings } from "./spec-timings.ts";

const timed = (file: string, ...durations: number[]) => ({
  attempts: durations.map((durationMs) => ({ durationMs })),
  file,
});

const RUN = {
  results: [
    timed("a.e2e.ts", 1000),
    timed("a.e2e.ts", 9000, 2000),
    timed("b.e2e.ts"),
  ],
  serialGroups: [timed("b.e2e.ts", 5000)],
};

describe("spec timings", () => {
  test("a retried test counts once, and a serial group counts as a whole", () => {
    expect(Object.fromEntries(fileSeconds([{ run: RUN }]))).toEqual({
      "a.e2e.ts": 3,
      "b.e2e.ts": 5,
    });
  });

  test("a file averages only the runs that had it", () => {
    expect(
      averageSeconds([
        new Map([["a", 10]]),
        new Map([
          ["a", 20],
          ["b", 4],
        ]),
      ])
    ).toEqual({ a: 15, b: 4 });
  });
});

layer(ScriptServices, { excludeTestServices: true })(
  "reading them from GitHub",
  (it) => {
    it.live("skips runs that passed without running a spec", () =>
      Effect.gen(function* () {
        const outputs: Record<string, string> = {};
        const downloaded: string[] = [];
        const answer = (args: readonly string[]) => {
          if (args[0] === "run") {
            downloaded.push(args[2] ?? "");
            const dir = join(args.at(-1) ?? "", "e2e-pr-shard-1/.e2e/chromium");
            mkdirSync(dir, { recursive: true });
            writeFileSync(
              join(dir, "report.json"),
              JSON.stringify({ run: RUN })
            );
            return "";
          }
          return JSON.stringify(
            args[1]?.includes("/artifacts?")
              ? {
                  artifacts: [
                    { expired: false, workflow_run: { id: 1 } },
                    { expired: true, workflow_run: { id: 2 } },
                  ],
                }
              : { workflow_runs: [{ id: 3 }, { id: 2 }, { id: 1 }] }
          );
        };
        yield* specTimings().pipe(
          Effect.provide(
            Layer.mergeAll(
              Actions.memory({ outputs, summary: [] }),
              Layer.succeed(Gh, {
                run: (args) =>
                  Effect.sync(() => ({
                    status: 0,
                    stderr: "",
                    stdout: answer(args),
                  })),
              }),
              ConfigProvider.layer(
                ConfigProvider.fromEnvRecord({ GITHUB_REPOSITORY: "o/r" })
              )
            )
          )
        );
        expect(downloaded).toEqual(["1"]);
        expect(JSON.parse(outputs.timings ?? "")).toEqual({
          "a.e2e.ts": 3,
          "b.e2e.ts": 5,
        });
      })
    );
  }
);
