import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PUBLIC_API_OPERATION_IDS } from "@teak/shared/publicApiContract";
import { OPENAPI_PATH, openApiJson } from "../scripts/generate-openapi";
import { buildPublicApiOpenApi } from "../src/openapi/document";

describe("the OpenAPI document", () => {
  test("has every public operation", () => {
    const document = buildPublicApiOpenApi();
    const ids = Object.values(document.paths).flatMap((item) =>
      Object.values(item as Record<string, { operationId?: string }>).map(
        (operation) => operation.operationId
      )
    );
    expect(ids.sort()).toEqual([...PUBLIC_API_OPERATION_IDS].sort());
  });

  test("states no non-JSON numbers and no leftover $defs", () => {
    const text = openApiJson();
    expect(text).not.toContain('"Infinity"');
    expect(text).not.toContain("#/$defs/");
  });

  test("openapi.json is current (run `bun run generate`)", () => {
    // Compared as JSON: Biome formats the committed file its own way.
    expect(JSON.parse(readFileSync(OPENAPI_PATH, "utf-8"))).toEqual(
      JSON.parse(openApiJson())
    );
  });
});
