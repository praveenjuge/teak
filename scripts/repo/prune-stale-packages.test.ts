import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { staleNestedPackages } from "./prune-stale-packages";

test("only nested packages bun.lock no longer places under their workspace are stale", () => {
  const root = mkdtempSync(join(tmpdir(), "prune-stale-"));
  const write = (path: string, text: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write("package.json", JSON.stringify({ workspaces: ["apps/*"] }));
  // A JSONC lockfile with a trailing comma, as Bun writes it. "teak-sdk" is
  // hoisted, so only teak-raycast/typescript stays nested.
  write(
    "bun.lock",
    `{ "packages": { "teak-sdk": [], "teak-raycast/typescript": [], }, }`
  );
  write("apps/raycast/package.json", JSON.stringify({ name: "teak-raycast" }));
  for (const pkg of ["typescript", "teak-sdk", "@scope/gone", ".vite"]) {
    mkdirSync(join(root, "apps/raycast/node_modules", pkg), {
      recursive: true,
    });
  }
  write("apps/web/package.json", JSON.stringify({ name: "teak-web" }));

  expect(staleNestedPackages(root).sort()).toEqual([
    "apps/raycast/node_modules/@scope/gone",
    "apps/raycast/node_modules/teak-sdk",
  ]);
});
