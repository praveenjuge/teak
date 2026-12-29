import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, layer, test } from "@teak/shared/testing/effectTest";
import { ConfigProvider, Effect, Layer } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import { Gh, type GhAnswer } from "../release/gh.ts";
import { Actions, exec } from "./actions.ts";
import { keptRun, needsRelease, PRODUCTS, start, tag } from "./version-tag.ts";

const fakeGh = (
  answer: (args: readonly string[]) => GhAnswer,
  calls: string[][]
) =>
  Layer.succeed(Gh, {
    run: (args) =>
      Effect.sync(() => {
        calls.push([...args]);
        return answer(args);
      }),
  });

const ok = (stdout = ""): GhAnswer => ({ status: 0, stderr: "", stdout });
const notFound: GhAnswer = { status: 1, stderr: "not found", stdout: "" };

const withEnv = <A, E, R>(
  values: Record<string, string>,
  effect: Effect.Effect<A, E, R>
) =>
  effect.pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(values)))
  );

describe("keptRun", () => {
  const run = (status: string, conclusion: string | null, title = "t") => ({
    status,
    conclusion,
    display_title: title,
    html_url: `${status}-${conclusion}-${title}`,
  });

  test("a run still going or green covers the release; a failed one doesn't", () => {
    expect(
      keptRun(
        {
          workflow_runs: [
            run("completed", "failure"),
            run("in_progress", null),
          ],
        },
        undefined
      )
    ).toBe("in_progress-null-t");
    expect(
      keptRun({ workflow_runs: [run("completed", "failure")] }, undefined)
    ).toBeUndefined();
  });

  test("Apple's run is told apart by title", () => {
    expect(
      keptRun(
        {
          workflow_runs: [
            run("completed", "success", "Apple macOS 1.2.3 (release)"),
          ],
        },
        "Apple iOS 1.2.3 (release)"
      )
    ).toBeUndefined();
  });
});

layer(ScriptServices)("needsRelease", (it) => {
  const repo = Effect.gen(function* () {
    const dir = mkdtempSync(join(tmpdir(), "version-tag-"));
    const git = (...args: string[]) =>
      exec(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: dir,
      });
    const commit = (version: string) =>
      Effect.gen(function* () {
        writeFileSync(
          join(dir, "package.json"),
          JSON.stringify({ name: "teak", version })
        );
        yield* git("add", "-A");
        yield* git("commit", "-q", "--allow-empty", "-m", version);
      });
    yield* git("init", "-q", "-b", "main");
    yield* commit("1.0.9");
    yield* git("tag", "v1.0.9");
    return { commit, dir, git };
  });

  it.live("sees a version change that isn't the push's last commit", () =>
    Effect.gen(function* () {
      const { commit, dir } = yield* repo;
      yield* commit("1.0.10");
      yield* commit("1.0.10");
      expect(yield* needsRelease(dir, "1.0.10")).toBe(true);
    })
  );

  it.live("releases a tagged version again only from its own commit", () =>
    Effect.gen(function* () {
      const { commit, dir, git } = yield* repo;
      yield* commit("1.0.10");
      yield* git("tag", "v1.0.10");
      expect(yield* needsRelease(dir, "1.0.10")).toBe(true);
      yield* commit("1.0.10");
      expect(yield* needsRelease(dir, "1.0.10")).toBe(false);
    })
  );

  it.live("refuses a version that skips one", () =>
    Effect.gen(function* () {
      const { commit, dir } = yield* repo;
      yield* commit("1.0.11");
      const error = yield* Effect.flip(needsRelease(dir, "1.0.11"));
      expect(error.message).toContain("1.0.11");
    })
  );
});

layer(ScriptServices)("tag", (it) => {
  const repo = Effect.gen(function* () {
    const dir = mkdtempSync(join(tmpdir(), "version-tag-"));
    const git = (...args: string[]) =>
      exec(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: dir,
      });
    yield* git("init", "-q", "-b", "main");
    yield* git("commit", "-q", "--allow-empty", "-m", "one");
    const first = (yield* git("rev-parse", "HEAD")).trim();
    yield* git("commit", "-q", "--allow-empty", "-m", "two");
    const second = (yield* git("rev-parse", "HEAD")).trim();
    yield* git("tag", "v1.0.0", first);
    return { dir, first, second };
  });

  it.live("accepts a tag already on this commit", () =>
    Effect.gen(function* () {
      const { dir, first } = yield* repo;
      const outputs: Record<string, string> = {};
      yield* withEnv(
        { TAG_NAME: "v1.0.0", GITHUB_SHA: first },
        tag(dir).pipe(
          Effect.provide(
            Layer.merge(
              Actions.memory({ outputs, summary: [] }),
              fakeGh(() => notFound, [])
            )
          )
        )
      );
      expect(outputs).toEqual({
        created: "false",
        release_ready: "true",
        tag_commit: first,
      });
    })
  );

  it.live("refuses a tag on another commit", () =>
    Effect.gen(function* () {
      const { dir, second } = yield* repo;
      const error = yield* withEnv(
        { TAG_NAME: "v1.0.0", GITHUB_SHA: second },
        tag(dir).pipe(
          Effect.provide(
            Layer.merge(
              Actions.memory({ outputs: {}, summary: [] }),
              fakeGh(() => notFound, [])
            )
          ),
          Effect.flip
        )
      );
      expect(error.message).toContain(`expected ${second}`);
    })
  );
});

layer(ScriptServices)("start", (it) => {
  it.live("dispatches each product unless a run already covers it", () =>
    Effect.gen(function* () {
      const calls: string[][] = [];
      const summary: string[] = [];
      const gh = fakeGh((args) => {
        if (args[0] === "api" && args[1]?.includes("npm-release.yml")) {
          return ok(
            JSON.stringify({
              workflow_runs: [
                {
                  status: "completed",
                  conclusion: "success",
                  display_title: "npm",
                  html_url: "https://github.com/run/1",
                },
              ],
            })
          );
        }
        return ok(args[0] === "api" ? "" : "");
      }, calls);
      yield* withEnv(
        {
          GITHUB_REPOSITORY: "o/r",
          TAG_NAME: "v1.2.3",
          TAG_COMMIT: "abc",
          VERSION: "1.2.3",
        },
        start().pipe(
          Effect.provide(
            Layer.merge(Actions.memory({ outputs: {}, summary }), gh)
          )
        )
      );
      expect(calls.filter((call) => call[0] === "workflow")).toEqual([
        [
          "workflow",
          "run",
          "extension-release.yml",
          "--repo",
          "o/r",
          "--ref",
          "v1.2.3",
        ],
        [
          "workflow",
          "run",
          "android-release.yml",
          "--repo",
          "o/r",
          "--ref",
          "v1.2.3",
        ],
        [
          "workflow",
          "run",
          "apple-release.yml",
          "--repo",
          "o/r",
          "--ref",
          "v1.2.3",
          "-f",
          "version=1.2.3",
          "-f",
          "platforms=ios",
          "-f",
          "dry_run=false",
        ],
      ]);
      expect(summary[1]).toBe(
        "- SDK, CLI and MCP Registry: already running or done, https://github.com/run/1"
      );
    })
  );

  test("every release workflow is a product", () => {
    expect(
      PRODUCTS("1.0.0")
        .map((product) => product.workflow)
        .sort()
    ).toEqual([
      "android-release.yml",
      "apple-release.yml",
      "extension-release.yml",
      "npm-release.yml",
    ]);
  });
});
