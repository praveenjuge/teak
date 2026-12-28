import { describe, expect, test } from "bun:test";
import { documentSize } from "../../src/appApi/value";

describe("stored sizes", () => {
  test("counts a new document's ID and creation time", () => {
    expect(documentSize({ a: "x" })).toBe(2 + 1 + 1 + 3 + 38 + 23);
    expect(documentSize({ _id: "id", _creationTime: 1 })).toBe(
      2 + 4 + 4 + 14 + 9
    );
  });
});
