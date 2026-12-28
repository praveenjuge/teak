import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { workspaceDirectories } from "./workspaces.ts";

const ROOT = join(import.meta.dir, "../..");

// Mozilla rebuilds the Firefox add-on from the sources archive, and Bun's
// frozen install needs the manifest of every workspace the lockfile names.
test("the extension's sources archive holds every workspace's manifest", () => {
  const config = readFileSync(
    join(ROOT, "apps/extension/wxt.config.ts"),
    "utf8"
  );
  const included = /includeSources: \[([^\]]*)\]/.exec(config)?.[1] ?? "";
  const globs = [...included.matchAll(/"([^"]+)"/g)].map(
    ([, glob = ""]) => new Bun.Glob(glob)
  );
  const manifests = workspaceDirectories(ROOT).map(
    (directory) => `${directory}/package.json`
  );
  expect(manifests.length).toBeGreaterThan(5);
  expect(
    manifests.filter((path) => !globs.some((glob) => glob.match(path)))
  ).toEqual([]);
});
