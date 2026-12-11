import fs from "node:fs";
import path from "node:path";
import { describe, expect, layer, test } from "@teak/effect-test";
import { Effect, FileSystem } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import {
  appleVersionSources,
  assertLockstep,
  assertNextRelease,
  npmLockFiles,
  parseVersion,
  releasedPackageFiles,
  releaseManifestFiles,
} from "./release-version.ts";

describe("release versions", () => {
  test("accepts only stable three-component versions", () => {
    expect(parseVersion("1.2.3")).toEqual([1, 2, 3]);
    expect(() => parseVersion("1.2")).toThrow();
    expect(() => parseVersion("1.2.3-beta.1")).toThrow();
  });

  test("permits only the next patch, minor or major", () => {
    expect(() => assertNextRelease("1.0.59", "1.0.60")).not.toThrow();
    expect(() => assertNextRelease("1.0.99", "1.1.0")).not.toThrow();
    expect(() => assertNextRelease("1.0.99", "2.0.0")).not.toThrow();
    expect(() => assertNextRelease("1.0.59", "1.0.61")).toThrow();
    expect(() => assertNextRelease("1.0.59", "1.0.59")).toThrow();
    expect(() => assertNextRelease("1.0.59", "1.1.1")).toThrow();
    expect(() => assertNextRelease("1.0.59", "1.2.0")).toThrow();
    expect(() => assertNextRelease("1.2.3", "2.0.1")).toThrow();
    expect(() => assertNextRelease("1.1.0", "1.0.100")).toThrow();
  });
});

layer(ScriptServices, { excludeTestServices: true })((it) => {
  describe("release version lockstep", () => {
    it.effect(
      "checks every shipped manifest, and no version on internal workspaces",
      () =>
        Effect.gen(function* () {
          const root = yield* FileSystem.FileSystem.pipe(
            Effect.flatMap((fs) =>
              fs.makeTempDirectoryScoped({ prefix: "teak-release-version-" })
            )
          );
          const broken = (expected: string) =>
            assertLockstep(root, "1.0.60").pipe(
              Effect.flip,
              Effect.map((error) => expect(error.message).toContain(expected))
            );
          for (const directory of [
            ...releasedPackageFiles.map((file) => path.dirname(file)),
            "packages/shared",
            "apps/apple/SafariExtension/Resources",
            "apps/apple/Teak.xcodeproj",
            "plugins/teak/.claude-plugin",
          ]) {
            fs.mkdirSync(path.join(root, directory), { recursive: true });
          }
          fs.writeFileSync(
            path.join(root, "package.json"),
            `${JSON.stringify({
              version: "1.0.60",
              workspaces: ["apps/*", "packages/*"],
            })}\n`
          );
          fs.writeFileSync(
            path.join(root, "packages/shared/package.json"),
            `${JSON.stringify({ name: "@teak/shared" })}\n`
          );
          for (const relative of [
            ...releasedPackageFiles.filter((file) => file !== "package.json"),
            "apps/apple/SafariExtension/Resources/manifest.json",
            "plugins/teak/.claude-plugin/plugin.json",
            "server.json",
          ]) {
            fs.writeFileSync(
              path.join(root, relative),
              `${JSON.stringify({ version: "1.0.60" })}\n`
            );
          }
          const [appleProjectYml, applePbxproj] = appleVersionSources;
          const writeAppleVersion = (version: string) => {
            fs.writeFileSync(
              path.join(root, appleProjectYml),
              `settings:\n  base:\n    MARKETING_VERSION: ${version}\n`
            );
            fs.writeFileSync(
              path.join(root, applePbxproj),
              `MARKETING_VERSION = ${version};\nMARKETING_VERSION = ${version};\n`
            );
          };
          yield* broken(`${appleProjectYml}: missing`);
          writeAppleVersion("1.0.60");

          expect(releaseManifestFiles()).toEqual(
            [
              ...releasedPackageFiles,
              "apps/apple/SafariExtension/Resources/manifest.json",
              "plugins/teak/.claude-plugin/plugin.json",
              "server.json",
            ].sort()
          );
          expect(yield* npmLockFiles(root)).toEqual([]);
          yield* assertLockstep(root, "1.0.60");

          fs.writeFileSync(
            path.join(root, "packages/shared/package.json"),
            `${JSON.stringify({ name: "@teak/shared", version: "1.0.60" })}\n`
          );
          yield* broken(
            "packages/shared/package.json: 1.0.60 (internal workspaces carry no version"
          );
          fs.writeFileSync(
            path.join(root, "packages/shared/package.json"),
            `${JSON.stringify({ name: "@teak/shared" })}\n`
          );

          fs.writeFileSync(
            path.join(root, applePbxproj),
            "MARKETING_VERSION = 1.0.60;\nMARKETING_VERSION = 1.0.59;\n"
          );
          yield* broken(`${applePbxproj} MARKETING_VERSION: 1.0.59`);
          // A temporary test fixture.
          // nosemgrep: javascript_pathtraversal_rule-non-literal-fs-filename
          fs.writeFileSync(path.join(root, appleProjectYml), "name: Teak\n");
          yield* broken(`${appleProjectYml} MARKETING_VERSION: missing`);
          writeAppleVersion("1.0.60");
          fs.writeFileSync(
            path.join(
              root,
              "apps/apple/SafariExtension/Resources/manifest.json"
            ),
            `${JSON.stringify({ version: "1.0.59" })}\n`
          );
          yield* broken(
            "apps/apple/SafariExtension/Resources/manifest.json: 1.0.59"
          );
          fs.writeFileSync(
            path.join(
              root,
              "apps/apple/SafariExtension/Resources/manifest.json"
            ),
            `${JSON.stringify({ version: "1.0.60" })}\n`
          );

          fs.writeFileSync(
            path.join(root, "server.json"),
            `${JSON.stringify({ version: "1.0.54" })}\n`
          );
          yield* broken("server.json: 1.0.54");
          fs.writeFileSync(
            path.join(root, "server.json"),
            `${JSON.stringify({ version: "1.0.60" })}\n`
          );

          fs.writeFileSync(
            path.join(root, "apps/web/package-lock.json"),
            `${JSON.stringify({
              version: "1.0.60",
              packages: { "": { version: "1.0.60" } },
            })}\n`
          );
          expect(yield* npmLockFiles(root)).toEqual([
            "apps/web/package-lock.json",
          ]);
          yield* assertLockstep(root, "1.0.60");

          fs.writeFileSync(
            path.join(root, "apps/web/package-lock.json"),
            `${JSON.stringify({
              version: "1.0.59",
              packages: { "": { version: "1.0.59" } },
            })}\n`
          );
          yield* broken("apps/web/package-lock.json version: 1.0.59");

          fs.writeFileSync(
            path.join(root, "packages/sdk/package.json"),
            `${JSON.stringify({ version: "1.0.59" })}\n`
          );
          yield* broken("packages/sdk/package.json: 1.0.59");
        })
    );
  });
});
