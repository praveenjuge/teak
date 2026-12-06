import { describe, expect, test } from "bun:test";
import type { FilesScrapeResultItem } from "@teak/files-protocol";
import {
  getSelectorValue,
  sanitizeImageUrl,
  sanitizeText,
  sanitizeUrl,
} from "./parsing";

describe("getSelectorValue", () => {
  test("skips empty leading results and returns the first with text", () => {
    const results = new Map<string, FilesScrapeResultItem[]>([
      ["title", [{ text: "  " }, { text: "Real title" }, { text: "Later" }]],
    ]);
    expect(
      getSelectorValue(results, { selector: "title", attribute: "text" })
    ).toBe("Real title");
  });

  test("uses the first result that has the requested attribute", () => {
    const results = new Map<string, FilesScrapeResultItem[]>([
      [
        "meta",
        [
          { attributes: [{ name: "name", value: "og:image" }] },
          {
            attributes: [{ name: "CONTENT", value: "https://a.test/i.png" }],
          },
        ],
      ],
    ]);
    expect(
      getSelectorValue(results, { selector: "meta", attribute: "content" })
    ).toBe("https://a.test/i.png");
  });
});

describe("sanitizeText", () => {
  test("collapses whitespace and returns undefined when nothing is left", () => {
    expect(sanitizeText("  foo   bar  ", 100)).toBe("foo bar");
    expect(sanitizeText("   ", 100)).toBeUndefined();
  });

  test("never cuts an emoji in half at the length limit", () => {
    expect(sanitizeText(`${"a".repeat(4)}\u{1F600} tail`, 5)).toBe("aaaa");
    expect(sanitizeText("aaa\u{1F600}", 5)).toBe("aaa\u{1F600}");
  });
});

describe("sanitizeUrl", () => {
  const baseUrl = "https://base.com";

  test("resolves relative urls", () => {
    expect(sanitizeUrl(baseUrl, "/foo")).toBe("https://base.com/foo");
  });

  test.each([
    "javascript:alert(1)",
    "data:image/png;base64,...",
    "ftp://example.com",
    "http://[",
  ])("rejects %s", (value) => {
    expect(sanitizeUrl(baseUrl, value)).toBeUndefined();
  });
});

describe("sanitizeImageUrl", () => {
  test("allows image data urls", () => {
    expect(
      sanitizeImageUrl("https://base.com", "data:image/png;base64,foo")
    ).toBe("data:image/png;base64,foo");
  });

  test.each(["data:text/html;base64,PHNjcmlwdD4=", "data:,plain"])(
    "rejects non-image data url %s",
    (value: string) => {
      expect(sanitizeImageUrl("https://base.com", value)).toBeUndefined();
    }
  );
});
