import { dirname, extname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Data, Effect, FileSystem, Result } from "effect";
import ts from "typescript";
import workspace from "./package.json" with { type: "json" };

class SdkBuildFailed extends Data.TaggedError("SdkBuildFailed")<{
  readonly message: string;
}> {}

const here = dirname(fileURLToPath(import.meta.url));
const sourceRoot = resolve(here, "src");
const sharedRoot = resolve(here, "../shared");
const apiRoot = resolve(here, "../api/src");
const entry = resolve(sourceRoot, "index.ts");
const effectEntry = resolve(sourceRoot, "effect.ts");
const schemaEntry = resolve(sourceRoot, "schema.ts");
const output = resolve(here, "dist");
const typesOutput = resolve(output, "types");

const declarationPath = (
  sourceFile: string
): Result.Result<string, SdkBuildFailed> => {
  const base = sourceFile.replace(/\.tsx?$/, ".d.ts");
  if (base.startsWith(`${sourceRoot}/`)) {
    return Result.succeed(resolve(typesOutput, relative(sourceRoot, base)));
  }
  if (base.startsWith(`${sharedRoot}/`)) {
    return Result.succeed(
      resolve(typesOutput, "shared", relative(sharedRoot, base))
    );
  }
  if (base.startsWith(`${apiRoot}/`)) {
    return Result.succeed(resolve(typesOutput, "api", relative(apiRoot, base)));
  }
  return Result.fail(
    new SdkBuildFailed({
      message: `The SDK cannot ship declarations for ${sourceFile}`,
    })
  );
};

const options: ts.CompilerOptions = {
  strict: true,
  declaration: true,
  emitDeclarationOnly: true,
  noEmitOnError: true,
  rootDir: resolve(here, ".."),
  paths: {
    "@teak/api/*": [resolve(apiRoot, "*")],
    "@teak/shared/*": [resolve(sharedRoot, "*")],
  },
  outDir: resolve(output, "unmapped"),
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ES2022,
  skipLibCheck: true,
};

/** An import as the published declarations write it. */
const publishedSpecifier = (
  specifier: string,
  fromSource: string
): Result.Result<string, SdkBuildFailed> =>
  Result.gen(function* () {
    if (specifier.startsWith("@teak/")) {
      const resolved = ts.resolveModuleName(
        specifier,
        fromSource,
        options,
        ts.sys
      ).resolvedModule?.resolvedFileName;
      if (!resolved) {
        return yield* Result.fail(
          new SdkBuildFailed({
            message: `Cannot resolve ${specifier} from ${fromSource}`,
          })
        );
      }
      const target = (yield* declarationPath(resolved)).replace(
        /\.d\.ts$/,
        ".js"
      );
      const from = yield* declarationPath(fromSource);
      const path = relative(dirname(from), target);
      return path.startsWith(".") ? path : `./${path}`;
    }
    return /^\.{1,2}\//.test(specifier) && !extname(specifier)
      ? `${specifier}.js`
      : specifier;
  });

/**
 * Rewrites every import as published. The compiler calls this, so an import
 * the SDK can't ship goes to `refused` and is left as it is.
 */
const rewriteSpecifiers =
  (
    refused: SdkBuildFailed[]
  ): ts.TransformerFactory<ts.SourceFile | ts.Bundle> =>
  (context) => {
    let fromSource = "";
    const rewrite = (node: ts.Expression) =>
      ts.isStringLiteral(node)
        ? ts.factory.createStringLiteral(
            Result.match(publishedSpecifier(node.text, fromSource), {
              onFailure: (error) => {
                refused.push(error);
                return node.text;
              },
              onSuccess: (specifier) => specifier,
            })
          )
        : node;
    const visit: ts.Visitor = (node) => {
      if (ts.isImportDeclaration(node)) {
        return ts.factory.updateImportDeclaration(
          node,
          node.modifiers,
          node.importClause,
          rewrite(node.moduleSpecifier),
          node.attributes
        );
      }
      if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
        return ts.factory.updateExportDeclaration(
          node,
          node.modifiers,
          node.isTypeOnly,
          node.exportClause,
          rewrite(node.moduleSpecifier),
          node.attributes
        );
      }
      if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      ) {
        return ts.factory.updateImportTypeNode(
          node,
          ts.factory.createLiteralTypeNode(
            rewrite(node.argument.literal) as ts.StringLiteral
          ),
          node.attributes,
          node.qualifier,
          node.typeArguments,
          node.isTypeOf
        );
      }
      return ts.visitEachChild(node, visit, context);
    };
    return (root) => {
      if (ts.isSourceFile(root)) {
        fromSource = root.fileName;
      }
      return ts.visitEachChild(root, visit, context);
    };
  };

interface Declaration {
  readonly path: string;
  readonly text: string;
}

/** The declarations the compiler emits for the three entry points. */
const compiledDeclarations: Effect.Effect<
  readonly Declaration[],
  SdkBuildFailed
> = Effect.gen(function* () {
  const program = ts.createProgram([entry, effectEntry, schemaEntry], options);
  const unmapped = resolve(output, "unmapped");
  const refused: SdkBuildFailed[] = [];
  const written: Declaration[] = [];
  const emitted = program.emit(
    undefined,
    (path, text) => {
      written.push({ path, text });
    },
    undefined,
    true,
    { afterDeclarations: [rewriteSpecifiers(refused)] }
  );
  const diagnostics = [
    ...ts.getPreEmitDiagnostics(program),
    ...emitted.diagnostics,
  ];
  if (emitted.emitSkipped || diagnostics.length > 0) {
    return yield* new SdkBuildFailed({
      message: ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCanonicalFileName: (file) => file,
        getCurrentDirectory: () => process.cwd(),
        getNewLine: () => "\n",
      }),
    });
  }
  const [unshippable] = refused;
  if (unshippable) {
    return yield* unshippable;
  }
  return yield* Effect.forEach(written, ({ path, text }) =>
    Effect.fromResult(
      declarationPath(
        resolve(
          options.rootDir as string,
          relative(unmapped, path).replace(/\.d\.ts$/, ".ts")
        )
      )
    ).pipe(
      Effect.map((target) => ({
        path: target,
        text: text.replace(
          /import\("(\.{1,2}\/[^"]+?)(?<!\.js)"\)/g,
          (_, specifier: string) => `import("${specifier}.js")`
        ),
      }))
    )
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
      ({ logs }) =>
        new SdkBuildFailed({
          message: [`Bundling ${naming} failed`, ...logs.map(String)].join(
            "\n"
          ),
        })
    )
  );

const EFFECT_PEER = ["effect", "effect/*"];

const build = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(output, { recursive: true, force: true });

  const declarations = yield* compiledDeclarations;
  yield* Effect.forEach(
    declarations,
    ({ path, text }) =>
      fs
        .makeDirectory(dirname(path), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(path, text))),
    { discard: true }
  );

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
      ".": { types: "./types/index.d.ts", import: "./index.js" },
      "./effect": { types: "./types/effect.d.ts", import: "./effect.js" },
      "./schema": { types: "./types/schema.d.ts", import: "./schema.js" },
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
