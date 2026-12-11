import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, TestClock, test } from "@teak/effect-test";
import { Effect, Fiber, Layer } from "effect";
import { Gh, type GhAnswer } from "./gh.ts";
import { createRelease, waitForRelease } from "./github-release.ts";

const WORKFLOWS = join(import.meta.dir, "../../.github/workflows");

test("only Version Tag creates a GitHub Release; release workflows wait for it", () => {
  // Release jobs used to race `gh release create … || true` with different
  // titles. Each workflow that uploads to a release waits for it instead.
  const creators: string[] = [];
  const uploadersThatDontWait: string[] = [];
  for (const name of readdirSync(WORKFLOWS).sort()) {
    const text = readFileSync(join(WORKFLOWS, name), "utf8");
    if (
      /gh release create|github-release\.ts create|releases.*-X POST/.test(text)
    ) {
      creators.push(name);
    }
    if (
      text.includes("gh release upload") &&
      !text.includes("github-release.ts wait")
    ) {
      uploadersThatDontWait.push(name);
    }
  }
  expect(creators).toEqual(["version-tag.yml"]);
  expect(uploadersThatDontWait).toEqual([]);
});

test("Version Tag dispatches every product's release workflow", () => {
  const versionTag = Bun.YAML.parse(
    readFileSync(join(WORKFLOWS, "version-tag.yml"), "utf8")
  ) as { jobs: { release: { steps: { run?: string }[] } } };
  const script = versionTag.jobs.release.steps.map((step) => step.run).join("");
  const dispatched = [...script.matchAll(/\|([\w-]+-release\.yml)\|/g)].map(
    ([, workflow]) => workflow as string
  );
  const releases = readdirSync(WORKFLOWS).filter((name) =>
    name.endsWith("-release.yml")
  );
  expect([...dispatched].sort()).toEqual(releases.sort());
  for (const workflow of dispatched) {
    const release = Bun.YAML.parse(
      readFileSync(join(WORKFLOWS, workflow), "utf8")
    ) as { on: Record<string, unknown> };
    expect({
      workflow,
      dispatchable: "workflow_dispatch" in release.on,
    }).toEqual({ workflow, dispatchable: true });
  }
});

const missing: GhAnswer = {
  status: 1,
  stderr: "release not found",
  stdout: "",
};
const ok: GhAnswer = { status: 0, stderr: "", stdout: "{}" };

/** A fake `gh` that answers `release view` from `views` in order. */
const fakeGh = (views: GhAnswer[]) => {
  const calls: (readonly string[])[] = [];
  const layer = Layer.succeed(Gh, {
    run: (args) =>
      Effect.sync(() => {
        calls.push(args);
        return args[1] === "view" ? (views.shift() ?? ok) : ok;
      }),
  });
  return { calls, layer };
};

describe("createRelease", () => {
  it.effect("creates a missing release titled with its tag", () =>
    Effect.gen(function* () {
      const gh = fakeGh([missing]);
      expect(
        yield* createRelease("praveenjuge/teak", "v1.0.94").pipe(
          Effect.provide(gh.layer)
        )
      ).toBe("created");
      expect(gh.calls[1]).toEqual([
        "release",
        "create",
        "v1.0.94",
        "--repo",
        "praveenjuge/teak",
        "--verify-tag",
        "--title",
        "v1.0.94",
        "--generate-notes",
      ]);
    })
  );

  it.effect("leaves an existing release alone", () =>
    Effect.gen(function* () {
      const gh = fakeGh([ok]);
      expect(
        yield* createRelease("praveenjuge/teak", "v1.0.94").pipe(
          Effect.provide(gh.layer)
        )
      ).toBe("exists");
      expect(gh.calls).toHaveLength(1);
    })
  );

  it.effect("fails on any other error instead of creating blindly", () =>
    Effect.gen(function* () {
      const gh = fakeGh([{ status: 1, stderr: "HTTP 403", stdout: "" }]);
      const error = yield* createRelease("praveenjuge/teak", "v1.0.94").pipe(
        Effect.provide(gh.layer),
        Effect.flip
      );
      expect(error.message).toBe("HTTP 403");
      expect(gh.calls).toHaveLength(1);
    })
  );

  for (const [repository, tag] of [
    ["../other", "v1.0.94"],
    ["praveenjuge/teak", "--help"],
  ]) {
    it.effect(`rejects unsafe identity ${repository} ${tag}`, () =>
      Effect.gen(function* () {
        const gh = fakeGh([]);
        const error = yield* createRelease(repository, tag).pipe(
          Effect.provide(gh.layer),
          Effect.flip
        );
        expect(error.message).toBe("Invalid GitHub Release identity.");
        expect(gh.calls).toHaveLength(0);
      })
    );
  }
});

describe("waitForRelease", () => {
  it.effect("says how to create a release that never appears", () =>
    Effect.gen(function* () {
      const gh = fakeGh(Array.from({ length: 100 }, () => missing));
      const fiber = yield* waitForRelease("praveenjuge/teak", "v1.0.94").pipe(
        Effect.provide(gh.layer),
        Effect.flip,
        Effect.forkChild
      );
      yield* TestClock.adjust("11 minutes");
      const error = yield* Fiber.join(fiber);
      expect(error.message).toContain(
        "bun --no-env-file scripts/release/github-release.ts create praveenjuge/teak v1.0.94"
      );
      // It never creates the release itself, and gave up at 10 minutes.
      expect(gh.calls.every((args) => args[1] === "view")).toBe(true);
      expect(gh.calls).toHaveLength(41);
    })
  );

  it.effect("fails at once when GitHub refuses", () =>
    Effect.gen(function* () {
      const gh = fakeGh([{ status: 1, stderr: "HTTP 401", stdout: "" }]);
      const error = yield* waitForRelease("praveenjuge/teak", "v1.0.94").pipe(
        Effect.provide(gh.layer),
        Effect.flip
      );
      expect(error.message).toBe("HTTP 401");
      expect(gh.calls).toHaveLength(1);
    })
  );
});
