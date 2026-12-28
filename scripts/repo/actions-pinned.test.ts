import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, layer, test } from "@teak/shared/testing/effectTest";
import { Effect, FileSystem } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import { readYaml } from "./files.ts";

const ROOT = join(import.meta.dir, "../..");

const ACTION_FILES = await Effect.runPromise(
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) =>
      fs.glob(
        [
          ".github/workflows/*.yml",
          ".github/workflows/*.yaml",
          ".github/actions/*/action.yml",
        ],
        { root: ROOT }
      )
    ),
    Effect.provide(ScriptServices)
  )
);
const actionFiles = (): string[] => ACTION_FILES;
const USES_RE = /uses:\s*([^\s#]+)[^\S\n]*(?:#[^\S\n]*(\S+))?/g;
const PINNED_RE = /^[^@]+@[0-9a-f]{40}$/;
const EXACT_VERSION_RE = /^v\d+\.\d+\.\d+$/;

interface ActionUse {
  file: string;
  label?: string;
  ref: string;
}

export const listThirdPartyUses = (): ActionUse[] => {
  const uses: ActionUse[] = [];
  for (const file of actionFiles()) {
    const content = readFileSync(join(ROOT, file), "utf-8");
    for (const match of content.matchAll(USES_RE)) {
      const ref = match[1] ?? "";
      if (ref.startsWith("./") || ref.startsWith("docker://")) {
        continue;
      }
      uses.push({ file, ref, label: match[2] });
    }
  }
  return uses;
};

layer(ScriptServices, { excludeTestServices: true })(
  "workflow and action YAML",
  (it) => {
    for (const file of actionFiles()) {
      it.effect(`${file} parses as YAML`, () =>
        Effect.asVoid(readYaml(join(ROOT, file)))
      );
    }
  }
);

describe("workflows and actions", () => {
  test("every local action a workflow uses exists", () => {
    for (const file of actionFiles()) {
      const content = readFileSync(join(ROOT, file), "utf-8");
      for (const match of content.matchAll(/uses:\s*(\.\/\S+)/g)) {
        const action = match[1] ?? "";
        expect(
          existsSync(join(ROOT, action, "action.yml")),
          `${file}: ${action}`
        ).toBe(true);
      }
    }
  });
});

/** The tool versions each workflow sets, such as `ASC_VERSION: "5.14.0"`. */
export const toolVersions = (
  files: readonly { content: string; file: string }[]
): Map<string, Map<string, string[]>> => {
  const tools = new Map<string, Map<string, string[]>>();
  for (const { content, file } of files) {
    for (const [, name = "", version = ""] of content.matchAll(
      /^\s+([A-Z][A-Z_]*_VERSION):\s*"([^"$]+)"/gm
    )) {
      const versions = tools.get(name) ?? new Map<string, string[]>();
      versions.set(version, [...(versions.get(version) ?? []), file]);
      tools.set(name, versions);
    }
  }
  return tools;
};

const mixedTools = (tools: Map<string, Map<string, string[]>>): string[] =>
  [...tools]
    .filter(([, versions]) => versions.size > 1)
    .map(
      ([name, versions]) =>
        `${name}: ${[...versions].map(([version, files]) => `${version} in ${files.join(", ")}`).join("; ")}`
    );

describe("tool versions", () => {
  test("a tool runs one version across all workflows", () => {
    const tools = toolVersions(
      actionFiles().map((file) => ({
        content: readFileSync(join(ROOT, file), "utf-8"),
        file,
      }))
    );
    expect(tools.has("ASC_VERSION")).toBe(true);
    expect(mixedTools(tools)).toEqual([]);
  });

  test("two versions of one tool are reported with their files", () => {
    expect(
      mixedTools(
        toolVersions([
          { content: 'env:\n  ASC_VERSION: "3.6.1"\n', file: "a.yml" },
          { content: 'env:\n  ASC_VERSION: "5.14.0"\n', file: "b.yml" },
        ])
      )
    ).toEqual(["ASC_VERSION: 3.6.1 in a.yml; 5.14.0 in b.yml"]);
  });
});

/** Tools named with only a major or minor version, such as `web-ext@8`. */
export const floatingTools = (content: string): string[] =>
  [
    ...content.matchAll(
      /(?:^|["'`\s])(@?[a-z][\w./-]*@\d+(?:\.\d+)?)(?=["'`\s]|$)/gm
    ),
  ].map((match) => match[1] ?? "");

describe("tools run on demand", () => {
  test("a major version alone floats, an exact one doesn't", () => {
    expect(
      floatingTools('run: npx -y web-ext@8 lint\nbunx "web-ext@8.10.0" x@3.1')
    ).toEqual(["web-ext@8", "x@3.1"]);
  });

  test("CI names an exact version of every tool it downloads", () => {
    const scripts = [
      ...new Bun.Glob("scripts/{ci,release}/**/*.ts").scanSync(ROOT),
    ].filter((file) => !file.endsWith(".test.ts"));
    const floating = [...actionFiles(), ...scripts].flatMap((file) =>
      floatingTools(readFileSync(join(ROOT, file), "utf-8")).map(
        (tool) => `${file}: ${tool}`
      )
    );
    expect(floating).toEqual([]);
  });
});

describe("actions pinned", () => {
  test("every third-party action pins a full commit SHA", () => {
    const uses = listThirdPartyUses();
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) {
      expect(use.ref, `${use.file}: ${use.ref}`).toMatch(PINNED_RE);
    }
  });

  test("every pin names its exact release, the same one wherever it appears", () => {
    const labels = new Map<string, string>();
    for (const use of listThirdPartyUses()) {
      expect(use.label ?? "", `${use.file}: ${use.ref}`).toMatch(
        EXACT_VERSION_RE
      );
      const seen = labels.get(use.ref);
      expect(seen ?? use.label, `${use.file}: ${use.ref}`).toBe(use.label);
      labels.set(use.ref, use.label ?? "");
    }
  });

  test("every action runs one release across all workflows", () => {
    const pins = new Map<string, string>();
    for (const use of listThirdPartyUses()) {
      const action = use.ref.slice(0, use.ref.lastIndexOf("@"));
      const seen = pins.get(action);
      expect(seen ?? use.ref, `${use.file}: ${action}`).toBe(use.ref);
      pins.set(action, use.ref);
    }
  });
});
