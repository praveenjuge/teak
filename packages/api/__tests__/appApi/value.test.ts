import { describe, expect, test } from "bun:test";
import { documentSize } from "../../src/appApi/value";

describe("stored sizes", () => {
  test("counts a new document's ID and creation time", () => {
    expect(documentSize({ a: "x" })).toBe(2 + 1 + 1 + 3 + 37 + 22);
    expect(documentSize({ id: "id", creationTime: 1 })).toBe(
      2 + 3 + 4 + 13 + 9
    );
  });
});
