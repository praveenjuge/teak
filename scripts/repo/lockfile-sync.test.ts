import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, layer, test } from "@teak/shared/testing/effectTest";
import { Effect, FileSystem } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import {
  isSnapshotFile,
  pinnedBunVersion,
  runFrozenCheck,
  stagedSnapshot,
} from "./check-lockfile.ts";

const ROOT = join(import.meta.dir, "../..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8"));

describe("lockfile sync", () => {
  test("pre-commit runs the lockfile guard first", () => {
    expect(pkg.scripts["pre-commit"]).toStartWith(
      "bun --no-env-file run scripts/repo/check-lockfile.ts && "
    );
    expect(pkg.scripts.prepare).toContain("core.hooksPath .githooks");
    expect(readFileSync(join(ROOT, ".githooks/pre-commit"), "utf-8")).toBe(
      "#!/bin/sh\nbun run pre-commit\n"
    );
  });

  test("guard runs under the Bun that CI pins", () => {
    expect(pinnedBunVersion(JSON.stringify(pkg))).toBe(Bun.version);
    expect(pinnedBunVersion('{"packageManager":"bun@1.4.2"}')).toBe("1.4.2");
    expect(pinnedBunVersion('{"packageManager":"npm@10.0.0"}')).toBeUndefined();
  });

  test("snapshot covers every install input", () => {
    expect(isSnapshotFile("package.json")).toBe(true);
    expect(isSnapshotFile("apps/docs/package.json")).toBe(true);
    expect(isSnapshotFile("bun.lock")).toBe(true);
    expect(isSnapshotFile("bunfig.toml")).toBe(true);
    expect(isSnapshotFile("patches/@scope%2Fpkg@1.0.0.patch")).toBe(true);
    expect(isSnapshotFile("apps/docs/bun.lock.md")).toBe(false);
  });
});

// Bun's install can take more than the default 5 s while other suites run.
const INSTALL_TIMEOUT_MS = 30_000;

layer(ScriptServices, { excludeTestServices: true })(
  "lockfile sync against the staged snapshot",
  (it) => {
    it.effect(
      "committed bun.lock matches the manifests",
      () =>
        Effect.gen(function* () {
          const result = yield* runFrozenCheck(yield* stagedSnapshot);
          expect(result.output).not.toContain("lockfile had changes");
          expect(result.ok).toBe(true);
        }),
      INSTALL_TIMEOUT_MS
    );

    it.effect(
      "a lockfile that disagrees with a manifest is rejected",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* stagedSnapshot;
          const manifest = join(dir, "apps/docs/package.json");
          const docs = JSON.parse(yield* fs.readFileString(manifest));
          docs.dependencies = { ...docs.dependencies, "left-pad": "1.3.0" };
          yield* fs.writeFileString(manifest, JSON.stringify(docs, null, 2));
          const result = yield* runFrozenCheck(dir);
          expect(result.ok).toBe(false);
          expect(result.output).toContain("lockfile had changes");
        }),
      INSTALL_TIMEOUT_MS
    );
  }
);
