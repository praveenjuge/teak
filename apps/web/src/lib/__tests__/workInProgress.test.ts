import { expect, test } from "bun:test";
import { holdsWorkInProgress } from "../workInProgress";

test.each([
  [{ id: "a", isProcessing: true }, true],
  [{ id: "a", isProcessing: false }, false],
  [{ items: [{ id: "a" }, { id: "b", isProcessing: true }] }, true],
  [{ pages: [{ items: [] }, { items: [{ isProcessing: true }] }] }, true],
  [{ job: { isProcessing: true, status: "running" } }, true],
  [{ job: null }, false],
  [null, false],
])("%j holds work in progress: %p", (answer, working) => {
  expect(holdsWorkInProgress(answer)).toBe(working);
});
