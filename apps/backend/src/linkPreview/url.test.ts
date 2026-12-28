import { expect, test } from "bun:test";
import { normalizeUrl } from "./url";

test.each([
  ["example.com", "https://example.com"],
  ["localhost:3000", "https://localhost:3000"],
  ["http://example.com/path", "http://example.com/path"],
  [
    "example.com/path?key=value#section",
    "https://example.com/path?key=value#section",
  ],
])("normalizes %s to %s", (input, expected) => {
  expect(normalizeUrl(input)).toBe(expected);
});
