import { describe, expect, test } from "bun:test";
import { linkCredits } from "../linkCredits";

describe("linkCredits", () => {
  test("names the author, the publisher and the date", () => {
    expect(
      linkCredits({
        author: "Jane Doe",
        hostname: "example.com",
        publishedAt: "2024-03-05",
        publisher: "The Daily Paper",
      })
    ).toEqual({
      author: "Jane Doe",
      published: "Mar 5, 2024",
      publisher: "The Daily Paper",
    });
  });

  test.each([
    ["The Verge", "theverge.com"],
    ["BBC", "www.bbc.co.uk"],
    ["github", "github.com"],
  ])("leaves out publisher %p that only repeats %p", (publisher, hostname) => {
    expect(
      linkCredits({ author: "Sam", hostname, publisher }).publisher
    ).toBeNull();
  });

  test("leaves out a publisher that repeats the author", () => {
    expect(
      linkCredits({ author: "Paul Graham", publisher: "paul graham" })
    ).toMatchObject({ author: "Paul Graham", publisher: null });
  });

  test("drops a 'By' the page wrote", () => {
    expect(linkCredits({ author: "  by   Ada Lovelace " }).author).toBe(
      "Ada Lovelace"
    );
  });

  test.each([
    ["a profile URL", "https://www.facebook.com/someone"],
    ["a bare www link", "www.example.com/authors/x"],
    ["whitespace", "   "],
  ])("ignores an author that is %s", (_label, author) => {
    expect(linkCredits({ author }).author).toBeNull();
  });

  test("clips a very long author name", () => {
    const { author } = linkCredits({ author: "A".repeat(300) });
    expect(author?.length).toBeLessThanOrEqual(80);
    expect(author?.endsWith("…")).toBe(true);
  });

  test("keeps non-Latin names", () => {
    expect(
      linkCredits({ author: "山田太郎", publisher: "مجلة" })
    ).toMatchObject({ author: "山田太郎", publisher: "مجلة" });
  });

  test.each([
    ["2024-03-05T00:00:00.000Z", "Mar 5, 2024"],
    ["2024-03-06T04:30:00.000Z", "Mar 6, 2024"],
    ["not a date", null],
    ["", null],
    [undefined, null],
  ])("a page published %p shows %p", (publishedAt, expected) => {
    expect(linkCredits({ publishedAt }).published).toBe(expected);
  });
});
