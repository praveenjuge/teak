import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TEAK_TOOLS } from "@teak/api/mcp/catalog";
import { API_OPERATIONS } from "@teak/api/openapi/document";
import { readArguments } from "./new-operation.ts";
import {
  AREAS,
  type Area,
  type NewOperation,
  newOperationFiles,
} from "./new-operation-files.ts";

const ROOT = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const operationFor = (line: string): NewOperation => {
  const asked = readArguments(line.split(" "));
  if ("problem" in asked) {
    throw new Error(asked.problem);
  }
  return asked.operation;
};

const parses = (text: string) =>
  new Bun.Transpiler({ loader: "ts" }).transformSync(text);

describe("bun run new:operation", () => {
  test("adds an operation agents call to the API, backend, MCP and SDK", () => {
    const files = newOperationFiles(
      operationFor(
        "mergeTagStats PUT /v1/tags/{tag}/stats --area tags --body --sdk tags.stats"
      ),
      read
    );
    expect([...files.keys()]).toEqual([
      "packages/api/src/contract.ts",
      "packages/api/src/openapi/tags.ts",
      "packages/api/src/bodies.ts",
      "apps/core-worker/src/backend/tags/v1Writes.ts",
      "apps/core-worker/src/backend/tags/mergeTagStats.test.ts",
      "packages/api/src/mcp/catalog.ts",
      "packages/sdk/src/client.ts",
      "packages/sdk/src/index.ts",
      "packages/sdk/src/operations.ts",
    ]);
    for (const [path, text] of files) {
      expect(text, path).toMatch(/mergeTagStats|tags\.stats/);
      parses(text);
    }
    // Beside the other tag operations, not at the end.
    expect(files.get("packages/api/src/contract.ts")).toMatch(
      /"\/v1\/tags[^"]*"[ ,}\n]* {2}mergeTagStats: /
    );
  });

  test.each(Object.keys(AREAS) as Area[])(
    "finds the tables of the %s area for an operation of the apps",
    (area) => {
      for (const method of ["GET", "DELETE"]) {
        const files = newOperationFiles(
          operationFor(
            `checkNewThing ${method} /v1/things --area ${area} --apps`
          ),
          read
        );
        expect(files.size).toBe(4);
        for (const text of files.values()) {
          expect(text).toContain("checkNewThing");
          parses(text);
        }
      }
    }
  );

  test("refuses an operation that exists, and arguments it can't read", () => {
    expect(readArguments(["getMe", "GET", "/v1/x", "--area", "tags"])).toEqual({
      problem: "There is already an operation getMe.",
    });
    expect(readArguments(["getIt", "GET", "/v1/me", "--area", "tags"])).toEqual(
      { problem: "getMe is already GET /v1/me." }
    );
    expect(readArguments(["getIt", "GET", "me", "--area", "tags"])).toEqual({
      problem: expect.stringContaining("Usage"),
    });
  });
});

test("no operation still has the words new:operation leaves to write", () => {
  const unwritten = (value: unknown) =>
    JSON.stringify(value, (_key, entry) =>
      typeof entry === "function" ? String(entry) : entry
    ).includes("TODO");
  expect(
    Object.entries(API_OPERATIONS)
      .filter(([, { summary }]) => unwritten(summary))
      .map(([id]) => id)
  ).toEqual([]);
  expect(
    TEAK_TOOLS.filter(({ description, summary, title }) =>
      unwritten([description, summary, title])
    ).map(({ name }) => name)
  ).toEqual([]);
});
