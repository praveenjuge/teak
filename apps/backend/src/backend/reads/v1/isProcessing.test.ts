import { expect, test } from "bun:test";
import { isCardProcessing, isJobProcessing } from "./isProcessing";

test.each([
  [{ ai: { status: "pending" } }, true],
  [{ ai: { status: "completed" }, archive: { status: "in_progress" } }, true],
  [{ ai: { status: "completed" }, archive: { status: "failed" } }, false],
  [undefined, false],
])("a card is processing while any stage runs: %j", (stages, processing) => {
  expect(isCardProcessing({ processingStatus: stages })).toBe(processing);
});

test.each([
  ["uploading", true],
  ["queued", true],
  ["undoing", true],
  ["completed", false],
  ["canceled", false],
  ["stopped_at_limit", false],
])("a job that is %s: %p", (status, processing) => {
  expect(isJobProcessing(status)).toBe(processing);
});
