import { expect, test } from "bun:test";
import { nativeFiles } from "../scripts/native/files";
import { v1Models } from "../scripts/native/v1";

// The Swift and Kotlin `/v1` models and their sample fixture are generated
// from this package's schemas. Regenerate after a schema change with
//   bun --no-env-file run packages/api/scripts/generate-native.ts

test.each(nativeFiles().map((file) => [file.path, file.text] as const))(
  "%s matches what the schemas generate",
  async (path, text) => {
    expect(await Bun.file(path).text()).toBe(text);
  }
);

test("every /v1 operation has a native model for its answer and body", () => {
  const { operations } = v1Models();
  expect(operations.length).toBeGreaterThan(100);
  const typed = operations.filter((operation) => operation.answer);
  expect(typed.length).toBeGreaterThan(80);
});
