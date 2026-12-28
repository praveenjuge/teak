#!/usr/bin/env bun
// `bun run new:operation getTagStats GET "/v1/tags/{tag}/stats" --area tags`:
// adds a public API operation to every file that names one, with a TODO for
// each thing only a person can say. `--apps` is for one only Teak's own apps
// call, `--body` for one that reads JSON, and `--sdk tags.stats` names its SDK
// method. The steps are in
// apps/docs/content/docs/(open-source)/adding-a-feature.mdx.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  PUBLIC_API_OPERATIONS,
  type PublicApiMethod,
} from "@teak/api/contract";
import { Console, Effect, FileSystem } from "effect";
import { runCommand } from "../dev/proc.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import {
  AREAS,
  type Area,
  type NewOperation,
  newOperationFiles,
} from "./new-operation-files.ts";

const ROOT = join(import.meta.dir, "../..");
/** What is written from the schemas: the OpenAPI document and native models. */
const GENERATE = [
  "packages/api/scripts/generate-openapi.ts",
  "packages/api/scripts/generate-native.ts",
];
const METHODS = ["DELETE", "GET", "PATCH", "POST", "PUT"];
const USAGE = `Usage: bun run new:operation <operationId> <${METHODS.join("|")}> <path> --area <${Object.keys(AREAS).join("|")}> [--apps] [--body] [--sdk group.method]`;

const isArea = (value: unknown): value is Area =>
  typeof value === "string" && Object.hasOwn(AREAS, value);

/** The operation the arguments ask for, or why there can't be one. */
export const readArguments = (
  args: string[]
): { operation: NewOperation } | { problem: string } => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args,
    options: {
      apps: { default: false, type: "boolean" },
      area: { type: "string" },
      body: { default: false, type: "boolean" },
      sdk: { type: "string" },
    },
  });
  const [id = "", method = "", path = ""] = positionals;
  const { area, sdk = `${area}.${id}` } = values;
  if (
    !(
      /^[a-z][A-Za-z]+$/.test(id) &&
      METHODS.includes(method) &&
      /^\/v1(?:\/(?:[a-z-]+|\{[a-z][A-Za-z]*\}))+$/.test(path) &&
      isArea(area) &&
      /^\w+\.\w+$/.test(sdk)
    )
  ) {
    return { problem: USAGE };
  }
  if (Object.hasOwn(PUBLIC_API_OPERATIONS, id)) {
    return { problem: `There is already an operation ${id}.` };
  }
  const taken = Object.entries(PUBLIC_API_OPERATIONS).find(
    ([, spec]) => spec.method === method && spec.path === path
  );
  if (taken) {
    return { problem: `${taken[0]} is already ${method} ${path}.` };
  }
  return {
    operation: {
      area,
      forApps: values.apps,
      id,
      method: method as PublicApiMethod,
      path,
      sdk,
      takesBody: values.body,
    },
  };
};

const run = Effect.fnUntraced(function* (command: string[]) {
  const result = yield* runCommand(command, { cwd: ROOT, timeoutMs: 300_000 });
  if (result.exitCode !== 0) {
    return yield* new ScriptFailure({
      message: `${result.stdout}${result.stderr}`.trim(),
    });
  }
});

const main = Effect.fn("newOperation")(function* (args: string[]) {
  const asked = readArguments(args);
  if ("problem" in asked) {
    return yield* new ScriptFailure({ message: asked.problem });
  }
  const { operation } = asked;
  const files = yield* Effect.try({
    try: () =>
      newOperationFiles(operation, (path) =>
        readFileSync(join(ROOT, path), "utf8")
      ),
    catch: (error) => new ScriptFailure({ message: String(error) }),
  });
  const fs = yield* FileSystem.FileSystem;
  for (const [path, text] of files) {
    yield* fs.writeFileString(join(ROOT, path), text);
  }
  yield* run([
    join(ROOT, "node_modules/.bin/biome"),
    "check",
    "--write",
    ...files.keys(),
  ]);
  for (const script of GENERATE) {
    yield* run([process.execPath, "--no-env-file", "run", script]);
  }
  yield* Console.log(
    [
      `Added ${operation.id} to:`,
      ...[...files.keys()].map((path) => `  ${path}`),
      "and to what is generated from the schemas. After changing one, run:",
      ...GENERATE.map((script) => `  bun --no-env-file run ${script}`),
      "",
      "Now write each TODO: git diff | grep TODO",
      ...(operation.forApps
        ? []
        : [
            "Then its CLI command (apps/cli/src/index.ts, library.ts and operations.ts),",
            "or say in scripts/repo/public-parity.ts why the CLI has none.",
          ]),
      "bun run test fails until they're all written.",
    ].join("\n")
  );
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
