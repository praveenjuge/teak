import { describe, expect, test } from "bun:test";
import { dirname } from "node:path";
import { CONVEX_DIR, convexModules } from "./convex-modules.ts";

const CONVEX_PACKAGE = dirname(
  Bun.resolveSync("convex/package.json", CONVEX_DIR)
);
const esbuild: typeof import("esbuild") = await import(
  Bun.resolveSync("esbuild", CONVEX_PACKAGE)
);

const NON_ACTION_BUILDERS =
  /import\s*\{([^}]*)\}\s*from\s*["'][./]*_generated\/server["']/g;
const NON_ACTION =
  /\b(query|mutation|internalQuery|internalMutation|httpAction)\b/g;

// The options `convex deploy` gives esbuild for the default V8 runtime
// (convex/dist/esm/bundler/debugBundle.js `innerEsbuild`).
const bundleIsolate = (entryPoints: string[]) =>
  esbuild.build({
    absWorkingDir: CONVEX_DIR,
    entryPoints,
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "esnext",
    jsx: "automatic",
    outdir: "out",
    outbase: CONVEX_DIR,
    conditions: ["convex", "module"],
    splitting: true,
    write: false,
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "convex-runtime-shims",
        setup(build) {
          build.onResolve(
            { filter: /^(node:)?async_hooks$|^server-only$|\.wasm$/ },
            (args) => ({
              path: args.path,
              namespace: "shim",
            })
          );
          build.onLoad({ filter: /.*/, namespace: "shim" }, () => ({
            contents: "export default {}",
            loader: "js",
          }));
        },
      },
    ],
  });

describe("Convex runtimes", () => {
  const modules = convexModules();

  test('modules without "use node" bundle for the V8 runtime', async () => {
    const isolate = modules
      .filter(({ runtime }) => runtime === "isolate")
      .map(({ file }) => file);
    const errors = await bundleIsolate(isolate).then(
      () => [],
      (error: { errors: import("esbuild").Message[] }) =>
        error.errors.map(
          ({ location, text }) => `${location?.file}:${location?.line} ${text}`
        )
    );
    expect(
      errors,
      'A V8 module imports Node APIs, directly or through a package or a "use node" file. Move the Node code into an action in a "use node" file, and pass what V8 code needs as an argument (see linkMetadata/ssrf.ts).'
    ).toEqual([]);
  });

  test('"use node" modules define only actions', () => {
    const offenders = modules
      .filter(({ runtime }) => runtime === "node")
      .flatMap(({ file, source }) =>
        [...source.matchAll(NON_ACTION_BUILDERS)].flatMap((match) =>
          [...(match[1] ?? "").matchAll(NON_ACTION)].map(
            (builder) => `${file}: ${builder[1]}`
          )
        )
      );
    expect(
      offenders,
      'Convex runs only actions in "use node" files. Move queries, mutations and HTTP actions into a V8 module beside it (see workflows/orphanSweepQueries.ts).'
    ).toEqual([]);
  });
});
