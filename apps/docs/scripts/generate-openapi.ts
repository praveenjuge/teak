import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPublicApiOpenApi } from "@teak/shared/publicApiOpenApi/document";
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

export const writeIfChanged = (
  path: string,
  content: string
): "wrote" | "unchanged" => {
  mkdirSync(dirname(path), { recursive: true });
  const previous = existsSync(path) ? readFileSync(path, "utf-8") : null;
  if (previous === content) {
    return "unchanged";
  }
  writeFileSync(path, content);
  return "wrote";
};

const spec = {
  ...buildPublicApiOpenApi(),
  servers: [
    { url: "https://teakvault.com/api" },
    { url: "https://api.teakvault.com" },
  ],
};

if (import.meta.main) {
  const outputs: [string, string][] = [
    [outPath, buildSpecJson(spec)],
    [join(tablesDir, "public-operations.mdx"), publicOperationsTable(spec)],
    [join(tablesDir, "app-operations.mdx"), appOperationsTable(spec)],
  ];
  for (const [path, content] of outputs) {
    const result = writeIfChanged(path, content);
    console.log(`${result === "wrote" ? "Wrote" : "Unchanged"} ${path}`);
  }
}
