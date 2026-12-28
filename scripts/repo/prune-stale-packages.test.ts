import { join } from "node:path";
import { expect, layer } from "@teak/shared/testing/effectTest";
import { Effect, FileSystem } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import { staleNestedPackages } from "./prune-stale-packages.ts";

layer(ScriptServices, { excludeTestServices: true })((it) => {
  it.effect(
    "only nested packages bun.lock no longer places under their workspace are stale",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({
          prefix: "prune-stale-",
        });
        const write = Effect.fnUntraced(function* (path: string, text: string) {
          yield* fs.makeDirectory(join(root, path, ".."), { recursive: true });
          yield* fs.writeFileString(join(root, path), text);
        });
        yield* write(
          "package.json",
          JSON.stringify({ workspaces: ["apps/*"] })
        );
        // A JSONC lockfile with a trailing comma, as Bun writes it. "teak-sdk"
        // is hoisted, so only teak-raycast/typescript stays nested.
        yield* write(
          "bun.lock",
          `{ "packages": { "teak-sdk": [], "teak-raycast/typescript": [], }, }`
        );
        yield* write(
          "apps/raycast/package.json",
          JSON.stringify({ name: "teak-raycast" })
        );
        for (const pkg of ["typescript", "teak-sdk", "@scope/gone", ".vite"]) {
          yield* fs.makeDirectory(
            join(root, "apps/raycast/node_modules", pkg),
            {
              recursive: true,
            }
          );
        }
        yield* write(
          "apps/web/package.json",
          JSON.stringify({ name: "teak-web" })
        );

        expect((yield* staleNestedPackages(root)).sort()).toEqual([
          "apps/raycast/node_modules/@scope/gone",
          "apps/raycast/node_modules/teak-sdk",
        ]);
      })
  );
});
