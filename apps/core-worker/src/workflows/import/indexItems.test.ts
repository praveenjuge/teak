import { describe, expect, test } from "bun:test";
import { normalizeIndexItem } from "./indexItems";

describe("normalizeIndexItem", () => {
  test("skips a link the file already listed under another address", () => {
    const seen = new Set<string>();
    const statuses = [
      "https://www.example.com/post/",
      "http://example.com/post?utm_medium=x",
      "https://example.com/post?id=2",
    ].map(
      (url, index) =>
        normalizeIndexItem(
          { type: "link", content: url, url },
          index,
          new Map(),
          seen
        ).status
    );
    expect(statuses).toEqual(["pending", "skipped", "pending"]);
  });
});
