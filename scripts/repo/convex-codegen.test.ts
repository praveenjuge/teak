import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONVEX_DIR, convexModules } from "./convex-modules.ts";

const committedModules = (): string[] => {
  const dts = readFileSync(join(CONVEX_DIR, "_generated/api.d.ts"), "utf8");
  const start = dts.indexOf("declare const fullApi");
  const block = dts.slice(start, dts.indexOf("}>;", start));
  return [...block.matchAll(/^\s+(?:"([^"]+)"|([\w$]+)): typeof /gm)]
    .map((match) => match[1] ?? match[2] ?? "")
    .sort();
};

test("packages/convex/_generated/api.d.ts lists every Convex module", () => {
  const expected = convexModules().map(({ module }) => module);
  const committed = committedModules();
  expect(
    {
      missing: expected.filter((module) => !committed.includes(module)),
      stale: committed.filter((module) => !expected.includes(module)),
    },
    "api.d.ts is stale. Run `bunx convex codegen` in packages/convex (or `bun run dev`) and commit packages/convex/_generated."
  ).toEqual({ missing: [], stale: [] });
});
