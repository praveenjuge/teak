import { describe, expect, test } from "bun:test";
import { englishTranslator } from "../englishTranslators";
import { formatLinkByline, formatPublishedDate } from "../linkByline";

const bylineT = englishTranslator("lib.linkByline");

describe("formatLinkByline", () => {
  test("joins author, publisher and date", () => {
    expect(
      formatLinkByline(
        {
          author: "Jane Doe",
          hostname: "example.com",
          publishedAt: "2024-03-05",
          publisher: "The Daily Paper",
        },
        bylineT
      )
    ).toBe("By Jane Doe · The Daily Paper · Mar 5, 2024");
  });

  test.each([
    ["The Verge", "theverge.com"],
    ["BBC", "www.bbc.co.uk"],
    ["github", "github.com"],
  ])("leaves out publisher %p that only repeats %p", (publisher, hostname) => {
    expect(
      formatLinkByline({ author: "Sam", hostname, publisher }, bylineT)
    ).toBe("By Sam");
  });

  test("leaves out a publisher that repeats the author", () => {
    expect(
      formatLinkByline(
        {
          author: "Paul Graham",
          hostname: "paulgraham.com",
          publisher: "paul graham",
        },
        bylineT
      )
    ).toBe("By Paul Graham");
  });

  test("does not double a 'By' the page already wrote", () => {
    expect(formatLinkByline({ author: "  by   Ada Lovelace " }, bylineT)).toBe(
      "By Ada Lovelace"
    );
  });

  test.each([
    ["a profile URL", "https://www.facebook.com/someone"],
    ["a bare www link", "www.example.com/authors/x"],
    ["whitespace", "   "],
  ])("ignores an author that is %s", (_label, author) => {
    expect(formatLinkByline({ author }, bylineT)).toBeNull();
  });

  test("clips a very long author name", () => {
    const byline = formatLinkByline({ author: "A".repeat(300) }, bylineT);
    expect(byline?.length).toBeLessThanOrEqual(84);
    expect(byline?.endsWith("…")).toBe(true);
  });

  test("keeps non-Latin names", () => {
    expect(
      formatLinkByline({ author: "山田太郎", publisher: "مجلة" }, bylineT)
    ).toBe("By 山田太郎 · مجلة");
  });

  test("returns null when the page named nothing", () => {
    expect(formatLinkByline({ hostname: "example.com" }, bylineT)).toBeNull();
  });
});

describe("formatPublishedDate", () => {
  test.each([
    ["2024-03-05T00:00:00.000Z", "Mar 5, 2024"],
    ["2024-03-06T04:30:00.000Z", "Mar 6, 2024"],
  ])("formats %p as %p", (value, expected) => {
    expect(formatPublishedDate(value)).toBe(expected);
  });

  test.each([
    ["garbage", "not a date"],
    ["empty", ""],
    ["undefined", undefined],
  ])("ignores %s", (_label, value) => {
    expect(formatPublishedDate(value)).toBeNull();
  });
});
