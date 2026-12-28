import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Data, Effect, FileSystem } from "effect";
import workspace from "./package.json" with { type: "json" };

class SdkBuildFailed extends Data.TaggedError("SdkBuildFailed")<{
  readonly message: string;
}> {}

const here = dirname(fileURLToPath(import.meta.url));
const sourceRoot = resolve(here, "src");
const packagesRoot = resolve(here, "..");
const entry = resolve(sourceRoot, "index.ts");
const effectEntry = resolve(sourceRoot, "effect.ts");
const schemaEntry = resolve(sourceRoot, "schema.ts");
/**
 * An entry of the declarations only. Bun leaves an import of `@teak/shared` in
 * a declaration as it is written unless a file of that package is an entry.
 */
const sharedEntry = resolve(packagesRoot, "shared/files/fileKinds.ts");
const output = resolve(here, "dist");
const typesOutput = resolve(output, "types");

const EFFECT_PEER = ["effect", "effect/*"];

const failed = (what: string, logs: readonly unknown[]) =>
  new SdkBuildFailed({
    message: [`${what} failed`, ...logs.map(String)].join("\n"),
  });

/**
 * Writes the three entry points' declarations, and those of every workspace
 * file they reach, under `types/`. This is a build of its own because Bun
 * minifies less in a build that also writes declarations.
 */
const declarations = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { logs, outputs, success } = yield* Effect.promise(() =>
    Bun.build({
      entrypoints: [entry, effectEntry, schemaEntry, sharedEntry],
      root: packagesRoot,
      target: "browser",
      external: EFFECT_PEER,
      dts: true,
      throw: false,
    })
  );
  if (!success) {
    return yield* failed("Writing the declarations", logs);
  }
  yield* Effect.forEach(
    outputs.filter(({ kind }) => kind === "declaration"),
    (declaration) =>
      Effect.gen(function* () {
        const path = resolve(typesOutput, declaration.path);
        const text = yield* Effect.promise(() => declaration.text());
        // The package can't install a workspace package, and Bun doesn't say
        // when it leaves an import of one behind: its types would be `any`.
        const [unshippable] = /"@teak\/[^"]+"/.exec(text) ?? [];
        if (unshippable) {
          return yield* new SdkBuildFailed({
            message: `The SDK cannot ship ${unshippable}, imported by ${declaration.path}`,
          });
        }
        yield* fs.makeDirectory(dirname(path), { recursive: true });
        yield* fs.writeFileString(path, text);
      }),
    { discard: true }
  );
});

const bundle = (entrypoint: string, naming: string, external?: string[]) =>
  Effect.promise(() =>
    Bun.build({
      entrypoints: [entrypoint],
      outdir: output,
      naming,
      target: "browser",
      format: "esm",
      minify: true,
      throw: false,
      ...(external ? { external } : {}),
    })
  ).pipe(
    Effect.filterOrFail(
      ({ success }) => success,
      ({ logs }) => failed(`Bundling ${naming}`, logs)
    )
  );

const build = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(output, { recursive: true, force: true });

  yield* declarations;
  yield* bundle(entry, "index.js");
  yield* bundle(effectEntry, "effect.js", EFFECT_PEER);
  yield* bundle(schemaEntry, "schema.js", EFFECT_PEER);

  const published = {
    name: workspace.name,
    version: workspace.version,
    description: workspace.description,
    repository: workspace.repository,
    license: workspace.license,
    type: workspace.type,
    exports: {
      ".": { types: "./types/sdk/src/index.d.ts", import: "./index.js" },
      "./effect": {
        types: "./types/sdk/src/effect.d.ts",
        import: "./effect.js",
      },
      "./schema": {
        types: "./types/sdk/src/schema.d.ts",
        import: "./schema.js",
      },
    },
    peerDependencies: workspace.peerDependencies,
    peerDependenciesMeta: workspace.peerDependenciesMeta,
    publishConfig: workspace.publishConfig,
  };
  yield* fs.writeFileString(
    resolve(output, "package.json"),
    `${JSON.stringify(published, null, 2)}\n`
  );
  yield* Effect.forEach(
    ["README.md", "LICENSE"],
    (file) => fs.copyFile(resolve(here, file), resolve(output, file)),
    { discard: true }
  );
});

BunRuntime.runMain(build.pipe(Effect.provide(BunServices.layer)));
