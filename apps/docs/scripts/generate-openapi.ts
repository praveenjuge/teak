import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPublicApiOpenApi } from "@teak/api/openapi/document";
import { runScript } from "@teak/scripts/lib/runtime";
import { Console, Effect, FileSystem, Option } from "effect";
import {
  appOperationsTable,
  publicOperationsTable,
} from "../lib/apiOperationTables";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const generatedDir = join(root, ".generated");
const outPath = join(generatedDir, "openapi.json");
// Inside the content root, which `<include>` requires; the underscore keeps
// it off the site. Ignored by git.
const tablesDir = join(root, "content/docs/(developers)/_generated");

export const buildSpecJson = (spec: unknown): string =>
  `${JSON.stringify(spec, null, 2)}\n`;

/** Writes `content` unless the file already holds it, so mtimes stay put. */
export const writeIfChanged = Effect.fn("writeIfChanged")(function* (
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
  runScript(main);
}
