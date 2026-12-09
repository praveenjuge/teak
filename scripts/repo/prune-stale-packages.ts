/**
 * Postinstall: delete packages in a workspace's own node_modules that bun.lock
 * no longer puts there. Bun nests a copy when a workspace needs a version
 * other than the hoisted one, but leaves it behind once the lockfile drops
 * it, so an older checkout keeps loading the old copy (teak-raycast kept
 * teak-sdk 1.0.93 after its pin moved to the workspace's 1.1.0).
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { workspaceDirectories } from "./workspaces";

/** Paths like `apps/raycast/node_modules/teak-sdk`, relative to `root`. */
export function staleNestedPackages(root: string): string[] {
  const { packages } = Bun.JSONC.parse(
    readFileSync(join(root, "bun.lock"), "utf8")
  ) as { packages: Record<string, unknown> };
  return workspaceDirectories(root).flatMap((directory) => {
    const modules = join(root, directory, "node_modules");
    if (!existsSync(modules)) {
      return [];
    }
    const { name } = JSON.parse(
      readFileSync(join(root, directory, "package.json"), "utf8")
    ) as { name: string };
    // Dot folders (.bin, .vite, .cache) belong to tools, not to the lockfile.
    return readdirSync(modules)
      .filter((entry) => !entry.startsWith("."))
      .flatMap((entry) =>
        entry.startsWith("@")
          ? readdirSync(join(modules, entry)).map(
              (scoped) => `${entry}/${scoped}`
            )
          : [entry]
      )
      .filter((pkg) => !(`${name}/${pkg}` in packages))
      .map((pkg) => `${directory}/node_modules/${pkg}`);
  });
}

if (import.meta.main) {
  const root = join(import.meta.dir, "../..");
  for (const path of staleNestedPackages(root)) {
    rmSync(join(root, path), { force: true, recursive: true });
    console.log(`Removed ${path}: bun.lock no longer installs it there.`);
    // Drop the commands it linked, which now point nowhere.
    const bin = join(
      root,
      path.slice(0, path.indexOf("/node_modules/")),
      "node_modules/.bin"
    );
    for (const command of existsSync(bin) ? readdirSync(bin) : []) {
      if (!existsSync(join(bin, command))) {
        rmSync(join(bin, command), { force: true });
      }
    }
  }
}
