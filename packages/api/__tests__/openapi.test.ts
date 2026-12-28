import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { OPENAPI_PATH, openApiJson } from "../scripts/generate-openapi";
import {
  CARD_ID_LOOKUP_PARAM,
  CARD_LIST_PARAMS,
  PUBLIC_API_OPERATION_IDS,
} from "../src/contract";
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

  test("listCards documents exactly the card list parameters", () => {
    const paths = buildPublicApiOpenApi().paths as Record<
      string,
      { get?: { parameters?: { name: string }[] } } | undefined
    >;
    const parameters = (paths["/v1/cards"]?.get?.parameters ?? []).map(
      (parameter) => parameter.name
    );
    expect(parameters.sort()).toEqual(
      [...Object.keys(CARD_LIST_PARAMS), CARD_ID_LOOKUP_PARAM].sort()
    );
  });

  test("states no non-JSON numbers and no leftover $defs", () => {
    const text = openApiJson();
    expect(text).not.toContain('"Infinity"');
    expect(text).not.toContain("#/$defs/");
  });

  test("defines every schema it refers to", () => {
    const text = openApiJson();
    const { schemas } = JSON.parse(text).components;
    const missing = [
      ...text.matchAll(/"#\/components\/schemas\/([^"/]+)"/g),
    ].filter(([, name]) => !(name && name in schemas));
    expect(missing.map(([, name]) => name)).toEqual([]);
  });

  test("openapi.json is current (run `bun run generate`)", () => {
    // Compared as JSON: Biome formats the committed file its own way.
    expect(JSON.parse(readFileSync(OPENAPI_PATH, "utf-8"))).toEqual(
      JSON.parse(openApiJson())
    );
  });
});
