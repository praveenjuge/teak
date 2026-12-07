import { expect, test } from "bun:test";
import { isFilesOp } from "./opSpecs";

test.each([
  ["an op the backend calls", "store-linked-pdf", true],
  ["a Worker op", "analyze-image", true],
  ["an unknown op", "process_image", false],
  ["an inherited property", "toString", false],
])("knows %s", (_name, op, known) => {
  expect(isFilesOp(op)).toBe(known);
});
