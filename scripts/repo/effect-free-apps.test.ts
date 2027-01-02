import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { EFFECT_FREE_APPS } from "../ci/effect-gate.ts";

// The docs and marketing site, the Apple app and the Android app stay free of
// Effect: nothing under them imports it, and nothing the site is built from
// reaches it through another workspace.

const ROOT = join(import.meta.dir, "../..");
const EFFECT = /^(effect|@effect\/[^/]+)(\/|$)/;
const isEffect = (specifier: string) =>
  EFFECT.test(specifier) || specifier === "teak-sdk/effect";

const tracked = Bun.spawnSync(
  [
    "git",
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    ...EFFECT_FREE_APPS,
  ],
  { cwd: ROOT }
)
  .stdout.toString()
  .split("\n")
  .filter(
    (path) =>
      /\.([cm]?[jt]sx?|astro)$/.test(path) && existsSync(join(ROOT, path))
  );

const typescript = new Bun.Transpiler({ loader: "ts" });
const jsx = new Bun.Transpiler({ loader: "tsx" });

/** An Astro component's frontmatter and its bundled scripts, which are the `<script>`s with no attributes. */
const astroCode = (source: string): string[] => [
  /^---\n([\s\S]*?)\n---/.exec(source)?.[1] ?? "",
  ...[...source.matchAll(/<script>([\s\S]*?)<\/script[^>]*>/gi)].map(
    (match) => match[1] ?? ""
  ),
];

/** The modules a file loads; type-only imports are left out. */
const importsOf = (path: string, source: string): string[] =>
  (path.endsWith(".astro") ? astroCode(source) : [source]).flatMap((code) =>
    (path.endsWith("x") ? jsx : typescript)
      .scanImports(code.replace(/^#!.*/, ""))
      .map((found) => found.path)
  );

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** A repo file an import names, or undefined for an installed package. */
const repoFile = (specifier: string, from: string): string | undefined => {
  if (!/^(\.|@teak\/|teak-sdk)/.test(specifier)) {
    return;
  }
  const target = Bun.resolveSync(
    specifier.replace(/\?.*$/, ""),
    dirname(join(ROOT, from))
  );
  return /\.[cm]?[jt]sx?$/.test(target) ? relative(ROOT, target) : undefined;
};

/** The import chain from `entry` to Effect, if there is one. */
const chainToEffect = (
  entry: string,
  seen: Set<string>
): string[] | undefined => {
  if (seen.has(entry)) {
    return;
  }
  seen.add(entry);
  for (const specifier of importsOf(entry, read(entry))) {
    if (isEffect(specifier)) {
      return [entry, specifier];
    }
    const next = repoFile(specifier, entry);
    const rest = next && chainToEffect(next, seen);
    if (rest) {
      return [entry, ...rest];
    }
  }
};

describe("apps that stay free of Effect", () => {
  test("reads imports, not types or prose", () => {
    expect(
      importsOf("a.ts", 'import { Effect } from "effect"; Effect.x')
    ).toEqual(["effect"]);
    expect(importsOf("a.ts", 'import type { Effect } from "effect";')).toEqual(
      []
    );
    expect(
      importsOf(
        "a.astro",
        '---\nimport a from "effect";\na();\n---\n<p/><script>import b from "effect/ui"; b();</script>'
      )
    ).toEqual(["effect", "effect/ui"]);
    expect(
      importsOf("a.astro", '<script>import "effect";</SCRIPT\n><p>no code</p>')
    ).toEqual(["effect"]);
  });

  test("none of their files imports it, tests and types included", () => {
    expect(tracked.length).toBeGreaterThan(50);
    const imports =
      /(?:\bfrom|\bimport|\brequire\()\s*\(?\s*["'](effect|effect\/[^"']+|@effect\/[^"']+|teak-sdk\/effect|@teak\/(?:scripts\/lib\/runtime|shared\/testing\/)[^"']*)["']/;
    expect(tracked.filter((path) => imports.test(read(path)))).toEqual([]);
  });

  test("the docs site's manifest doesn't depend on it", () => {
    const manifest = JSON.parse(read("apps/docs/package.json"));
    const names = Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    });
    expect(names.filter(isEffect)).toEqual([]);
  });

  test("nothing the site is built from reaches it through another workspace", () => {
    const seen = new Set<string>();
    const chains = tracked
      .filter(
        (path) => path.startsWith("apps/docs/") && !/\.test\.ts$/.test(path)
      )
      .flatMap((path) => {
        const chain = chainToEffect(path, seen);
        return chain ? [chain.join(" -> ")] : [];
      });
    expect(chains).toEqual([]);
    expect(seen).toContain("packages/shared/constants.ts");
  });
});
