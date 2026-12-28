import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import bunfig from "../../bunfig.toml";
import { workspaceDirectories } from "./workspaces";

const ROOT = join(import.meta.dir, "../..");
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies"] as const;
// Raycast installs from its own npm lockfile for the Raycast store and pins
// React to the version its runtime ships, so its ranges move on their own.
const INDEPENDENT_WORKSPACES = new Set(["apps/raycast"]);
// `npm publish` ships these manifests as they are and doesn't resolve
// `catalog:`, so they write out the catalog's range instead.
const NPM_PUBLISHED_WORKSPACES = new Set(["apps/cli"]);

interface LintConfig {
  overrides: { excludeFiles?: string[]; files: string[] }[];
  plugins: string[];
}

/** The folders of a pattern before its first wildcard. */
const literalPath = (pattern: string): string => {
  const parts = pattern.split("/");
  const wildcard = parts.findIndex((part) => /[*?[{]/.test(part));
  return parts.slice(0, wildcard === -1 ? undefined : wildcard).join("/");
};

const lintPaths = ({ overrides, plugins }: LintConfig): string[] => [
  ...plugins,
  ...overrides
    .flatMap(({ excludeFiles = [], files }) => [...files, ...excludeFiles])
    .map(literalPath)
    .filter((path) => path !== ""),
];

const workspaces = (): string[] => workspaceDirectories(ROOT);

interface RootManifest {
  catalog?: Record<string, string>;
  overrides?: Record<string, string | Record<string, string>>;
}

const rootManifest = (): RootManifest =>
  JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8")) as RootManifest;

const rootCatalog = (): Record<string, string> => rootManifest().catalog ?? {};

interface Dependency {
  field: (typeof DEPENDENCY_FIELDS)[number];
  name: string;
  range: string;
  workspace: string;
}

const dependencies = (): Dependency[] =>
  workspaces()
    .filter((workspace) => !INDEPENDENT_WORKSPACES.has(workspace))
    .flatMap((workspace) => {
      const manifest = JSON.parse(
        readFileSync(join(ROOT, workspace, "package.json"), "utf-8")
      ) as Partial<Record<string, Record<string, string>>>;
      return DEPENDENCY_FIELDS.flatMap((field) =>
        Object.entries(manifest[field] ?? {})
          .filter(([, range]) => !range.startsWith("workspace:"))
          .map(([name, range]) => ({ workspace, field, name, range }))
      );
    });

const testPreloads = (directory: string): string[] => {
  const config = join(ROOT, directory, "bunfig.toml");
  const { test: options } = existsSync(config)
    ? (Bun.TOML.parse(readFileSync(config, "utf-8")) as {
        test?: { preload?: string[] };
      })
    : {};
  return (options?.preload ?? []).map((path) =>
    relative(ROOT, resolve(ROOT, directory, path))
  );
};

describe("repo hygiene", () => {
  test.each([".", ...workspaces()])(
    "unit tests in %s can't reach the internet",
    (directory) => {
      // First, so whatever a later preload imports finds it in place.
      expect(testPreloads(directory)[0]).toBe(
        "packages/shared/testing/offline.ts"
      );
    }
  );

  test("every file bunfig.toml's lint rules name exists", () => {
    const paths = lintPaths(bunfig.lint as LintConfig);
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      expect(existsSync(join(ROOT, path)), `bunfig.toml names ${path}`).toBe(
        true
      );
    }
  });

  test("a dependency two workspaces share comes from the root catalog", () => {
    const catalog = rootCatalog();
    const users = new Map<string, string[]>();
    for (const { workspace, name } of dependencies()) {
      users.set(name, [...(users.get(name) ?? []), workspace]);
    }
    const missing = [...users]
      .filter(([name, using]) => new Set(using).size > 1 && !(name in catalog))
      .map(([name, using]) => `${name}: ${using.join(", ")}`);
    expect(missing).toEqual([]);
  });

  test("workspaces take catalog dependencies from the catalog", () => {
    const catalog = rootCatalog();
    const wrong = dependencies()
      .filter(({ workspace, name, range }) => {
        if (!(name in catalog)) {
          return range === "catalog:";
        }
        const expected = NPM_PUBLISHED_WORKSPACES.has(workspace)
          ? catalog[name]
          : "catalog:";
        return range !== expected;
      })
      .map(
        ({ workspace, field, name, range }) =>
          `${workspace} ${field}.${name}: ${range}`
      );
    expect(wrong).toEqual([]);
  });

  test("a package both pinned in overrides and in the catalog has one version", () => {
    const { catalog = {}, overrides = {} } = rootManifest();
    const pins = (tree: object): [string, string][] =>
      Object.entries(tree).flatMap(([name, value]): [string, string][] =>
        typeof value === "string" ? [[name, value]] : pins(value)
      );
    const differing = pins(overrides)
      .filter(([name]) => name in catalog)
      .filter(([name, version]) => catalog[name] !== version)
      .map(([name, version]) => `${name}: ${catalog[name]} vs ${version}`);
    expect(differing).toEqual([]);
  });

  test("development.mdx gives every override a reason", () => {
    const docs = readFileSync(
      join(ROOT, "apps/docs/content/docs/(open-source)/development.mdx"),
      "utf-8"
    );
    const raycast = JSON.parse(
      readFileSync(join(ROOT, "apps/raycast/package.json"), "utf-8")
    ) as RootManifest;
    const names = [
      ...Object.keys(rootManifest().overrides ?? {}),
      ...Object.keys(raycast.overrides ?? {}),
    ];
    expect(names.filter((name) => !docs.includes(`\`${name}\``))).toEqual([]);
  });

  test("every catalog entry has a workspace using it", () => {
    const used = new Set(dependencies().map(({ name }) => name));
    const unused = Object.keys(rootCatalog()).filter((name) => !used.has(name));
    expect(unused).toEqual([]);
  });

  // A file for one job goes in that job's folder. These serve the Worker as a
  // whole, or are named by a Dockerfile or a workflow.
  test("the backend's source has no loose files", () => {
    const source = join(ROOT, "apps/backend/src");
    const loose = readdirSync(source).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts")
    );
    expect(loose.sort()).toEqual(["errors.ts", "index.ts", "userAgent.ts"]);
  });
});
