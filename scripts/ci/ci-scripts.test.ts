import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, layer } from "@teak/shared/testing/effectTest";
import { ConfigProvider, Effect, Layer } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import { Gh } from "../release/gh.ts";
import { Actions, exec, outputLine } from "./actions.ts";
import { syncPlugin } from "./claude-plugin-sync.ts";
import { lastPassingCommit } from "./last-passing-commit.ts";
import { waitForHealth } from "./renderer.ts";

const withEnv = (values: Record<string, string>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(values)));

/** A git repository with two commits; `plugins/teak` changes in the second. */
const repo = Effect.gen(function* () {
  const dir = mkdtempSync(join(tmpdir(), "ci-scripts-"));
  const git = (...args: string[]) =>
    exec(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: dir,
    });
  yield* git("init", "-q", "-b", "main");
  mkdirSync(join(dir, "plugins/teak"), { recursive: true });
  writeFileSync(join(dir, "plugins/teak/plugin.json"), "{}\n");
  yield* git("add", "-A");
  yield* git("commit", "-q", "-m", "one");
  const first = (yield* git("rev-parse", "HEAD")).trim();
  writeFileSync(join(dir, "plugins/teak/README.md"), "# Teak\n");
  yield* git("add", "-A");
  yield* git("commit", "-q", "-m", "two");
  return { dir, first, git };
});

layer(ScriptServices, { excludeTestServices: true })("CI scripts", (it) => {
  it.effect("a multiline output gets a heredoc", () =>
    Effect.sync(() => {
      expect(outputLine("a", "1")).toBe("a=1\n");
      expect(outputLine("b", "x\ny")).toBe("b<<TEAK_EOF\nx\ny\nTEAK_EOF\n");
    })
  );

  it.live("the last passing commit is used only when it's an ancestor", () =>
    Effect.gen(function* () {
      const { dir, first } = yield* repo;
      const run = (sha: string) => {
        const outputs: Record<string, string> = {};
        return lastPassingCommit(dir, "e2e.yml").pipe(
          Effect.provide(
            Layer.merge(
              Actions.memory({ outputs, summary: [] }),
              Layer.succeed(Gh, {
                run: (args) =>
                  Effect.succeed({
                    status: 0,
                    stderr: "",
                    stdout: JSON.stringify({
                      workflow_runs: args.some((arg) =>
                        arg.includes("/workflows/e2e.yml/runs?branch=main")
                      )
                        ? [{ head_sha: sha }]
                        : [],
                    }),
                  }),
              })
            )
          ),
          withEnv({ GITHUB_REPOSITORY: "o/r" }),
          Effect.as(outputs)
        );
      };
      expect(yield* run(first)).toEqual({ sha: first });
      expect(yield* run("0".repeat(40))).toEqual({});
    })
  );

  it.live("the plugin mirror is the subtree of plugins/teak", () =>
    Effect.gen(function* () {
      const { dir, git } = yield* repo;
      yield* syncPlugin(dir, false).pipe(withEnv({ DEPLOY_KEY: "key" }));
      const files = yield* git("ls-tree", "--name-only", "teak-plugin");
      expect(files.trim().split("\n")).toEqual(["README.md", "plugin.json"]);
    })
  );

  it.live("waitForHealth waits until /health answers", () =>
    Effect.gen(function* () {
      let calls = 0;
      const server = Bun.serve({
        port: 0,
        fetch: () => {
          calls += 1;
          return new Response("ok", { status: calls < 2 ? 503 : 200 });
        },
      });
      yield* waitForHealth(`http://localhost:${server.port}/health`).pipe(
        Effect.ensuring(Effect.promise(() => server.stop(true)))
      );
      expect(calls).toBe(2);
    })
  );
});
