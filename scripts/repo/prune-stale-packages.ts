/**
 * Postinstall: delete packages in a workspace's own node_modules that bun.lock
 * no longer puts there. Bun nests a copy when a workspace needs a version
 * other than the hoisted one, but leaves it behind once the lockfile drops
 * it, so an older checkout keeps loading the old copy (teak-raycast kept
 * teak-sdk 1.0.93 after its pin moved to the workspace's 1.1.0).
 */
import { join } from "node:path";
import { Console, Effect, FileSystem, Schema } from "effect";
import { runScript } from "../lib/runtime.ts";
import { decodedWith, readJsonc } from "./files.ts";
import { workspaceDirectories } from "./workspaces.ts";

const Lockfile = Schema.Struct({
  packages: Schema.Record(Schema.String, Schema.Unknown),
});
const Manifest = Schema.Struct({ name: Schema.String });

const readLockfile = decodedWith(Lockfile)(readJsonc);
const readManifest = decodedWith(Manifest)(readJsonc);

/** Paths like `apps/raycast/node_modules/teak-sdk`, relative to `root`. */
export const staleNestedPackages = Effect.fn("staleNestedPackages")(function* (
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const { packages } = yield* readLockfile(join(root, "bun.lock"));
  const stale: string[] = [];
  for (const directory of workspaceDirectories(root)) {
    const modules = join(root, directory, "node_modules");
    if (!(yield* fs.exists(modules))) {
      continue;
    }
    const { name } = yield* readManifest(join(root, directory, "package.json"));
    // Dot folders (.bin, .vite, .cache) belong to tools, not to the lockfile.
    const installed = yield* fs.glob(["*", "@*/*"], { root: modules });
    stale.push(
      ...installed
        .filter((pkg) => !pkg.startsWith("@") || pkg.includes("/"))
        .filter((pkg) => !(`${name}/${pkg}` in packages))
        .map((pkg) => `${directory}/node_modules/${pkg}`)
    );
  }
  return stale;
});

const prune = Effect.fn("pruneStalePackages")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  for (const path of yield* staleNestedPackages(root)) {
    yield* fs.remove(join(root, path), { force: true, recursive: true });
    yield* Console.log(
      `Removed ${path}: bun.lock no longer installs it there.`
    );
    // Drop the commands it linked, which now point nowhere.
    const bin = join(
      root,
      path.slice(0, path.indexOf("/node_modules/")),
      "node_modules/.bin"
    );
    for (const command of yield* fs.glob("*", { root: bin })) {
      const target = join(bin, command);
      if (!(yield* fs.exists(target))) {
        yield* fs.remove(target, { force: true });
      }
    }
  }
});

if (import.meta.main) {
  runScript(prune(join(import.meta.dir, "../..")));
}
