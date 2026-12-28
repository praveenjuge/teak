import { expect, test } from "bun:test";
import { clientLists } from "../../service/clientLists";

// Installed apps and extensions read these for as long as they live. Adding a
// key here is fine; a key that goes missing or changes its shape needs a new
// path (`clientListsPath.ts`).
const V1_SHAPES = {
  cardTypeAliases: "string",
  cardTypeLabels: "string",
  colorHueAliases: "string",
  linkCategoryDoneVerbs: "string",
  searchIsWords: "string[]",
  visualStyleAliases: "string",
} as const;

const shapeOf = (value: unknown) =>
  Array.isArray(value) ? `${typeof value[0]}[]` : typeof value;

test("version 1 keeps every map installed apps read", () => {
  const served = JSON.parse(JSON.stringify(clientLists()));
  for (const [key, shape] of Object.entries(V1_SHAPES)) {
    const values = Object.values(served[key] ?? {});
    expect([key, ...new Set(values.map(shapeOf))]).toEqual([key, shape]);
  }
});

test("version 1 keeps every field of a file format installed apps read", () => {
  const served = JSON.parse(JSON.stringify(clientLists()));
  expect(served.genericMimeTypes).toContain("application/octet-stream");
  for (const format of served.fileFormats) {
    expect(format).toMatchObject({
      id: expect.any(String),
      cardType: expect.any(String),
      extension: expect.any(String),
      kind: expect.any(String),
      mimeType: expect.any(String),
      mimeTypes: expect.any(Array),
      preview: expect.any(String),
      suffixes: expect.any(Array),
    });
  }
});
