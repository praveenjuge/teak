import { describe, expect, test } from "@teak/effect-test";
import {
  banDrift,
  canLower,
  clean,
  counted,
  countSource,
  rises,
  workspaceOf,
  zero,
} from "./effect-gate.ts";

describe("countSource", () => {
  test("counts each kind of Promise code once", () => {
    const counts = countSource(
      "a.ts",
      [
        "export async function f() { await g(); }",
        "const h = async () => 1;",
        "const o = { async m() {} };",
        "class C { static async s() {} }",
        "new Promise((resolve) => resolve(1));",
        "Promise.all([]); Promise.resolve(1); Promise.allSettled([]);",
        "p.then(() => 1).then(() => 2);",
        "try { a(); } catch { b(); }",
        "fetch('/x'); globalThis.fetch('/y');",
      ].join("\n")
    );
    expect(counts).toEqual({
      async: 4,
      newPromise: 1,
      promiseApi: 3,
      thenChain: 2,
      tryCatch: 1,
      fetch: 2,
    });
  });

  test("leaves Effect code and bindings alone", () => {
    const counts = countSource(
      "a.ts",
      [
        "const run = Effect.gen(function* () { yield* Effect.tryPromise(() => x); });",
        "Effect.catch(run, () => Effect.void);",
        "env.ASSETS.fetch(request);",
        "Promise.prototype; const p: Promise<void> = x;",
      ].join("\n")
    );
    expect(counts).toEqual(zero());
  });

  test("skips code under Biome's no-promise-code suppression", () => {
    const counts = countSource(
      "a.tsx",
      [
        "// biome-ignore lint/plugin/no-promise-code: runs in the page.",
        "page.evaluate(async () => document.title);",
        "const later = async () => 1;",
      ].join("\n")
    );
    expect(counts.async).toBe(1);
  });

  test("skips every line in a biome-ignore-start/end range", () => {
    const counts = countSource(
      "a.ts",
      [
        "// biome-ignore-start lint/plugin/no-promise-code: runs in the page.",
        "page.evaluate(async () => {",
        "  await Promise.all([new Promise((resolve) => resolve(1))]);",
        "});",
        "// biome-ignore-end lint/plugin/no-promise-code: runs in the page.",
        "const later = async () => 1;",
      ].join("\n")
    );
    expect(counts).toEqual({ ...zero(), async: 1 });
  });
});

describe("the ratchet", () => {
  const counts = (async: number) => ({ ...zero(), async });

  test("a rise above the baseline is reported; a new workspace starts at 0", () => {
    expect(
      rises(
        { "apps/web": counts(3) },
        { "apps/web": counts(4), "apps/new": counts(1), "apps/x": zero() }
      )
    ).toEqual([
      { workspace: "apps/web", kind: "async", baseline: 3, now: 4 },
      { workspace: "apps/new", kind: "async", baseline: 0, now: 1 },
    ]);
  });

  test("a drop can lower the baseline", () => {
    expect(canLower({ "apps/web": counts(3) }, { "apps/web": counts(2) })).toBe(
      true
    );
    expect(canLower({ "apps/web": counts(3) }, { "apps/web": counts(3) })).toBe(
      false
    );
  });

  test("clean workspaces must be the ones Biome holds at zero", () => {
    const now = { "apps/a": zero(), "apps/b": counts(1), ".": zero() };
    expect(clean(now)).toEqual([".", "apps/a"]);
    expect(banDrift([], clean(now))).toEqual({
      missing: [".", "apps/a"],
      unclean: [],
    });
    expect(banDrift([".", "apps/a", "apps/b"], clean(now))).toEqual({
      missing: [],
      unclean: ["apps/b"],
    });
  });
});

describe("files", () => {
  test("tests, declarations and generated code aren't counted", () => {
    expect(counted("apps/web/src/a.ts")).toBe(true);
    expect(counted("apps/web/src/a.tsx")).toBe(true);
    expect(counted("apps/web/src/a.test.ts")).toBe(false);
    expect(counted("apps/web/src/__tests__/a.ts")).toBe(false);
    expect(counted("packages/tests/src/web/a.e2e.ts")).toBe(false);
    expect(counted("apps/web/env.d.ts")).toBe(false);
    expect(counted("apps/web/src/_generated/a.ts")).toBe(false);
    expect(counted("apps/web/a.css")).toBe(false);
  });

  test("a file belongs to the deepest workspace it sits in", () => {
    const of = workspaceOf(["apps/web", "packages/api", "scripts"]);
    expect(of("apps/web/src/a.ts")).toBe("apps/web");
    expect(of("scripts/ci/a.ts")).toBe("scripts");
    expect(of("apps/webby/a.ts")).toBe(".");
  });
});

describe("Astro components", () => {
  test("only the frontmatter is counted, on its own lines", () => {
    const source = [
      "---",
      "const a = await Promise.all([]);",
      "---",
      "<script>fetch('/x').then(() => 1)</script>",
    ].join("\n");
    expect(countSource("Page.astro", source)).toEqual({
      ...zero(),
      promiseApi: 1,
    });
    expect(counted("apps/docs/pages/changelog.astro")).toBe(true);
  });
});
