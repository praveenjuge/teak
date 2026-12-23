import { describe, expect, test } from "bun:test";
import { englishTranslator } from "../englishTranslators";
import {
  applyTagOperationToSummary,
  explainTagNameInput,
  isTagOperationStalled,
  TAG_OPERATION_OVERLAY_MS,
  type TagOperationView,
  tagDisplayName,
  tagsPageHref,
} from "../tags";

const errorsT = englishTranslator("errors");

const items = [
  { name: "design", count: 5 },
  { name: "web", count: 3 },
  { name: "ux", count: 2 },
];

const operation = (
  overrides: Partial<TagOperationView> = {}
): TagOperationView => ({
  _id: "op1",
  kind: "rename",
  from: "design",
  to: "Design Systems",
  status: "running",
  total: 300,
  processed: 0,
  changed: 120,
  ...overrides,
});

const NOW = 1_000_000;

describe("applyTagOperationToSummary", () => {
  test("a rename moves the count to the new name, re-sorted, as typed", () => {
    expect(applyTagOperationToSummary(items, operation(), NOW)).toEqual([
      { name: "design systems", count: 5, label: "Design Systems" },
      { name: "web", count: 3 },
      { name: "ux", count: 2 },
    ]);
  });

  test("a merge adds the count to the target", () => {
    expect(
      applyTagOperationToSummary(
        items,
        operation({ kind: "merge", from: "ux", to: "web" }),
        NOW
      )
    ).toEqual([
      { name: "design", count: 5 },
      { name: "web", count: 5 },
    ]);
  });

  test("a delete drops the tag", () => {
    expect(
      applyTagOperationToSummary(
        items,
        operation({ kind: "delete", from: "web", to: undefined }),
        NOW
      ).map((item) => item.name)
    ).toEqual(["design", "ux"]);
  });

  test("leaves the list alone once the counts have caught up, or after a failure", () => {
    expect(
      applyTagOperationToSummary(
        items,
        operation({
          status: "completed",
          completedAt: NOW - TAG_OPERATION_OVERLAY_MS - 1,
        }),
        NOW
      )
    ).toEqual(items);
    expect(
      applyTagOperationToSummary(items, operation({ status: "failed" }), NOW)
    ).toEqual(items);
    expect(
      applyTagOperationToSummary(
        items,
        operation({ updatedAt: NOW - 121_000 }),
        NOW
      )
    ).toEqual(items);
    expect(
      applyTagOperationToSummary(items, operation({ from: "missing" }), NOW)
    ).toEqual(items);
  });

  test("a rename that only changes the case shows the new casing", () => {
    expect(
      applyTagOperationToSummary(items, operation({ to: "Design" }), NOW)
    ).toEqual([
      { name: "design", count: 5, label: "Design" },
      { name: "web", count: 3 },
      { name: "ux", count: 2 },
    ]);
    expect(
      applyTagOperationToSummary(
        items,
        operation({ kind: "merge", to: "Design" }),
        NOW
      )
    ).toEqual(items);
  });
});

describe("tagDisplayName", () => {
  test("reads the casing a tag was typed in, else its key", () => {
    expect(tagDisplayName({ name: "design", count: 1, label: "Design" })).toBe(
      "Design"
    );
    expect(tagDisplayName({ name: "design", count: 1 })).toBe("design");
  });
});

describe("isTagOperationStalled", () => {
  test("a running change with no progress for two minutes has stopped", () => {
    const now = 10_000_000;
    expect(
      isTagOperationStalled(operation({ updatedAt: now - 121_000 }), now)
    ).toBe(true);
    expect(
      isTagOperationStalled(operation({ updatedAt: now - 30_000 }), now)
    ).toBe(false);
    expect(
      isTagOperationStalled(
        operation({ status: "completed", updatedAt: now - 600_000 }),
        now
      )
    ).toBe(false);
  });
});

describe("tag operation copy", () => {
  test("new names must be 1 to 64 characters", () => {
    expect(explainTagNameInput("  ", errorsT)).toBe("Name the tag");
    expect(explainTagNameInput("x".repeat(65), errorsT)).toBe(
      "Tags can be at most 64 characters"
    );
    expect(explainTagNameInput("ok", errorsT)).toBeNull();
  });
});

test("the tags page's address carries its search, and none when it's blank", () => {
  expect(tagsPageHref("design")).toBe("/tags?q=design");
  expect(tagsPageHref("a b")).toBe("/tags?q=a+b");
  expect(tagsPageHref("  ")).toBe("/tags");
});
