import { writeFileSync } from "node:fs";
import path from "node:path";
import { Data, Effect } from "effect";
import type { Plugin, Rolldown } from "vite";
import type { ClientBuild } from "../src/server/clientFiles.ts";

class BrowserBuildMissing extends Data.TaggedError("BrowserBuildMissing") {
  override readonly message =
    "The browser's build has to run before the Worker's.";
}

const ENTRY = "src/client.ts";
const VIRTUAL = "virtual:teak-client";
const RESOLVED = `\0${VIRTUAL}`;

const filesOf = (
  bundle: Rolldown.OutputBundle,
  fileName: string,
  found = new Set<string>()
): Set<string> => {
  const file = bundle[fileName];
  if (found.has(fileName) || file?.type !== "chunk") {
    return found;
  }
  found.add(fileName);
  for (const imported of file.imports) {
    filesOf(bundle, imported, found);
  }
  return found;
};

const stylesOf =
  (bundle: Rolldown.OutputBundle) =>
  (fileName: string): string[] => {
    const file = bundle[fileName];
    return file?.type === "chunk"
      ? [...(file.viteMetadata?.importedCss ?? [])]
      : [];
  };

/**
 * Tells the Worker which of the browser's files a page starts with, so it
 * can name them all in the page it renders. The browser's build runs first,
 * and the Worker's reads its file names from `virtual:teak-client`.
 */
export function clientFilesPlugin(): Plugin {
  let root = "";
  let built: ClientBuild | undefined;
  let dev = false;
  return {
    name: "teak:client-files",
    sharedDuringBuild: true,
    config: () => ({
      environments: {
        client: { build: { rolldownOptions: { input: { index: ENTRY } } } },
      },
    }),
    configResolved(config) {
      root = config.root;
      dev = config.command === "serve";
    },
    buildApp: (builder) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const { client } = builder.environments;
          if (client && !client.isBuilt) {
            yield* Effect.promise(() => builder.build(client));
          }
        })
      ),
    generateBundle(_options, bundle) {
      if (this.environment.name !== "client") {
        return;
      }
      const modules: Record<string, string[]> = {};
      const styles: Record<string, string[]> = {};
      let entry = "";
      for (const file of Object.values(bundle)) {
        if (file.type !== "chunk" || !file.facadeModuleId) {
          continue;
        }
        const name = path
          .relative(root, file.facadeModuleId)
          .replaceAll(path.sep, "/");
        const files = [...filesOf(bundle, file.fileName)];
        modules[name] = files.map((fileName) => `/${fileName}`);
        styles[name] = [...new Set(files.flatMap(stylesOf(bundle)))].map(
          (fileName) => `/${fileName}`
        );
        if (file.isEntry) {
          entry = `/${file.fileName}`;
        }
      }
      built = { entry, modules, styles };
    },
    // For the size check (scripts/ci/size-budget.ts), beside the build.
    writeBundle() {
      if (this.environment.name !== "client" && built) {
        writeFileSync(
          path.join(root, ".cloudflare/output/client-files.json"),
          JSON.stringify(built, null, 2)
        );
      }
    },
    resolveId: (id) => (id === VIRTUAL ? RESOLVED : undefined),
    load(id) {
      if (id !== RESOLVED) {
        return;
      }
      if (dev) {
        // Vite's own script comes first: it reloads the page after an edit.
        return `export default ${JSON.stringify({
          entry: `/${ENTRY}`,
          modules: { [ENTRY]: ["/@vite/client"] },
          styles: {},
        } satisfies ClientBuild)}`;
      }
      return Effect.runPromise(
        built
          ? Effect.succeed(`export default ${JSON.stringify(built)}`)
          : Effect.fail(new BrowserBuildMissing())
      );
    },
  };
}
