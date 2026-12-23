/**
 * Writes what the docs site renders the API reference from: the OpenAPI
 * document and the API guide's operation tables. The docs site's `generate`
 * runs it, so apps/docs itself never imports the contract or Effect.
 */
import { dirname, join } from "node:path";
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem, Option } from "effect";
import { buildPublicApiOpenApi } from "../src/openapi/document";
import {
  appOperationsTable,
  publicOperationsTable,
} from "../src/openapi/operationTables";

const DOCS = join(import.meta.dir, "../../../apps/docs");
const outPath = join(DOCS, ".generated/openapi.json");
// Inside the content root, which `<include>` requires; the underscore keeps
// it off the site. Ignored by git.
const tablesDir = join(DOCS, "content/docs/(developers)/_generated");

const buildSpecJson = (spec: unknown): string =>
  `${JSON.stringify(spec, null, 2)}\n`;

const writeIfChanged = Effect.fn("writeIfChanged")(function* (
  path: string,
  content: string
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(dirname(path), { recursive: true });
  const previous = yield* fs.readFileString(path).pipe(Effect.option);
  if (Option.getOrUndefined(previous) === content) {
    return "unchanged" as const;
  }
  yield* fs.writeFileString(path, content);
  return "wrote" as const;
});

const spec = {
  ...buildPublicApiOpenApi(),
  servers: [
    { url: "https://teakvault.com/api" },
    { url: "https://api.teakvault.com" },
  ],
};

const main = Effect.forEach(
  [
    [outPath, buildSpecJson(spec)],
    [join(tablesDir, "public-operations.mdx"), publicOperationsTable(spec)],
    [join(tablesDir, "app-operations.mdx"), appOperationsTable(spec)],
  ] as const,
  ([path, content]) =>
    writeIfChanged(path, content).pipe(
      Effect.flatMap((result) =>
        Console.log(`${result === "wrote" ? "Wrote" : "Unchanged"} ${path}`)
      )
    ),
  { discard: true }
);

if (import.meta.main) {
  BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
}
