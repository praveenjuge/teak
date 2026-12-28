import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, layer, test } from "@teak/shared/testing/effectTest";
import { Effect, Result } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import {
  readVersion,
  resolveBump,
  setAppleMarketingVersion,
  setManifestVersion,
  updateManifestVersions,
} from "./release-prepare.ts";
import {
  appleVersionSources,
  releasedPackageFiles,
} from "./release-version.ts";

const writeManifest = (path: string, version: string): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ name: "x", version })}\n`);
};

const writeRootManifest = (root: string, version: string): void => {
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "teak", version, workspaces: ["apps/*", "packages/*"] })}\n`
  );
};

const appleSafariManifest =
  "apps/apple/SafariExtension/Resources/manifest.json";
const appleProjectYml = (version: string) =>
  `settings:\n  base:\n    MARKETING_VERSION: ${version}\n    CURRENT_PROJECT_VERSION: "1"\n`;
const applePbxproj = (version: string) =>
  `\t\t\t\tCURRENT_PROJECT_VERSION = 1;\n\t\t\t\tMARKETING_VERSION = ${version};\n\t\t\t\tMARKETING_VERSION = ${version};\n`;

const writeAppleSources = (root: string, version: string): void => {
  const [projectYml, pbxproj] = appleVersionSources;
  for (const [relative, contents] of [
    [projectYml, appleProjectYml(version)],
    [pbxproj, applePbxproj(version)],
  ] as const) {
    const absolute = resolve(root, relative);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, contents);
  }
  writeManifest(join(root, appleSafariManifest), version);
  writeManifest(join(root, "server.json"), version);
  writeManifest(join(root, "plugins/teak/.claude-plugin/plugin.json"), version);
};

layer(ScriptServices)("setAppleMarketingVersion", (it) => {
  it.effect(
    "updates project.yml and the generated project without touching build numbers",
    () =>
      Effect.gen(function* () {
        const root = mkdtempSync(join(tmpdir(), "teak-release-"));
        writeAppleSources(root, "1.0.85");
        const [projectYml, pbxproj] = appleVersionSources.map((relative) =>
          resolve(root, relative)
        );
        expect(yield* setAppleMarketingVersion(projectYml, "1.0.86")).toBe(
          true
        );
        expect(yield* setAppleMarketingVersion(pbxproj, "1.0.86")).toBe(true);
        expect(readFileSync(projectYml, "utf-8")).toBe(
          appleProjectYml("1.0.86")
        );
        expect(readFileSync(pbxproj, "utf-8")).toBe(applePbxproj("1.0.86"));
        expect(yield* setAppleMarketingVersion(projectYml, "1.0.86")).toBe(
          false
        );
      })
  );

  it.effect("fails when a source has no marketing version", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "teak-release-"));
      const path = join(root, "project.yml");
      writeFileSync(path, "name: Teak\n");
      expect(
        (yield* Effect.flip(setAppleMarketingVersion(path, "1.0.86"))).message
      ).toContain("Missing Apple MARKETING_VERSION");
    })
  );
});

describe("resolveBump", () => {
  test("fresh on the next patch or minor", () => {
    expect(Result.getOrThrow(resolveBump("1.0.65", "1.0.66"))).toBe("fresh");
    expect(Result.getOrThrow(resolveBump("1.0.99", "1.1.0"))).toBe("fresh");
  });

  test("resume requires the flag when already at the target version", () => {
    expect(
      Result.getOrThrow(resolveBump("1.0.66", "1.0.66", { resume: true }))
    ).toBe("resume");
    expect(() => Result.getOrThrow(resolveBump("1.0.66", "1.0.66"))).toThrow();
  });

  test("rejects skipped or backward bumps", () => {
    expect(() => Result.getOrThrow(resolveBump("1.0.65", "1.0.67"))).toThrow();
    expect(() => Result.getOrThrow(resolveBump("1.0.66", "1.0.65"))).toThrow();
  });
});

layer(ScriptServices)("setManifestVersion", (it) => {
  it.effect("changes only the version and keeps the file's layout", () =>
    Effect.gen(function* () {
      const path = join(
        mkdtempSync(join(tmpdir(), "teak-release-")),
        "server.json"
      );
      const layout = (version: string) =>
        `{\n  "name": "x",\n  "version": "${version}",\n  "icons": [{ "sizes": ["any"] }]\n}\n`;
      writeFileSync(path, layout("1.0.99"));
      yield* setManifestVersion(path, "1.1.0");
      expect(readFileSync(path, "utf-8")).toBe(layout("1.1.0"));
    })
  );

  it.effect("refuses a manifest with a nested version", () =>
    Effect.gen(function* () {
      const path = join(
        mkdtempSync(join(tmpdir(), "teak-release-")),
        "server.json"
      );
      const source = `{"packages":[{"version":"1.0.99"}]}\n`;
      writeFileSync(path, source);
      expect(
        (yield* Effect.flip(setManifestVersion(path, "1.1.0"))).message
      ).toContain("top-level");
      expect(readFileSync(path, "utf-8")).toBe(source);
    })
  );
});

layer(ScriptServices)("updateManifestVersions", (it) => {
  it.effect("updates every tracked manifest to the target version", () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(tmpdir(), "teak-release-"));
      writeRootManifest(root, "1.0.65");
      for (const relative of releasedPackageFiles.filter(
        (file) => file !== "package.json"
      )) {
        writeManifest(join(root, relative), "1.0.65");
      }
      writeManifest(join(root, "packages/sdk/package.json"), "1.0.64");
      writeAppleSources(root, "1.0.65");
      const updated = yield* updateManifestVersions(root, "1.0.66");
      expect(updated).toContain("package.json");
      expect(updated).toContain("apps/web/package.json");
      expect(updated).toContain("packages/sdk/package.json");
      expect(updated).toContain(appleSafariManifest);
      expect(updated).toContain("server.json");
      for (const relative of appleVersionSources) {
        expect(updated).toContain(relative);
        expect(readFileSync(resolve(root, relative), "utf-8")).toContain(
          "1.0.66"
        );
      }
      expect(yield* readVersion(join(root, appleSafariManifest))).toBe(
        "1.0.66"
      );
      expect(yield* readVersion(join(root, "packages/sdk/package.json"))).toBe(
        "1.0.66"
      );
    })
  );
});
