import { describe, expect, layer, test } from "@teak/shared/testing/effectTest";
import { Effect, FileSystem, Result } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import {
  checkRuntimeVersion,
  isInstallStale,
  markInstallFresh,
  requiredNodeVersion,
} from "./capabilities.ts";

describe("checkRuntimeVersion", () => {
  test("ok on exact match with or without a v prefix", () => {
    expect(checkRuntimeVersion("1.4.0", "1.4.0")).toBe("ok");
    expect(checkRuntimeVersion("v22.23.2", "22.23.2")).toBe("ok");
  });

  test("warn on patch drift, mismatch otherwise", () => {
    expect(checkRuntimeVersion("v22.23.9", "22.23.2")).toBe("warn");
    expect(checkRuntimeVersion("v22.24.0", "22.23.2")).toBe("mismatch");
    expect(checkRuntimeVersion("v20.0.0", "22.23.2")).toBe("mismatch");
  });
});

describe("pinned versions", () => {
  test("engines.node must pin an exact version", () => {
    expect(requiredNodeVersion({ node: "22.23.2" }, "bun@1.4.0")).toEqual(
      Result.succeed("22.23.2")
    );
    for (const engines of [{}, { node: ">=22" }]) {
      const pinned = requiredNodeVersion(engines, "bun@1.4.0");
      expect(Result.isFailure(pinned) && pinned.failure.message).toContain(
        "engines.node"
      );
    }
  });
});

layer(ScriptServices)("isInstallStale", (it) => {
  const createProject = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "teak-setup-" });
    yield* fs.writeFileString(`${root}/bun.lock`, "lock v1");
    yield* fs.makeDirectory(`${root}/node_modules`);
    return root;
  });

  it.effect("stale when node_modules was not installed by setup", () =>
    Effect.gen(function* () {
      const root = yield* createProject;
      expect(yield* isInstallStale(root)).toBe(true);
    })
  );

  it.effect("fresh after setup marks the install of this bun.lock", () =>
    Effect.gen(function* () {
      const root = yield* createProject;
      yield* markInstallFresh(root);
      expect(yield* isInstallStale(root)).toBe(false);
    })
  );

  it.effect("stale again once bun.lock changes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* createProject;
      yield* markInstallFresh(root);
      yield* fs.writeFileString(`${root}/bun.lock`, "lock v2");
      expect(yield* isInstallStale(root)).toBe(true);
    })
  );
});
