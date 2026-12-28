import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import { parseRaindropCsv } from "./raindrop";

describe("backend raindrop CSV parser", () => {
  test("maps url, title, note, tags, folder, created, and favorite", () => {
    const createdAt = Date.parse("2023-05-15T10:30:00.000Z");
    const csv = [
      "id,title,note,excerpt,url,folder,tags,created,cover,highlights,favorite",
      `1,Example Site,A great resource,An excerpt,https://example.com,Design/Tools,"design, tools",2023-05-15T10:30:00.000Z,https://img.example/cover.png,,true`,
    ].join("\n");
    const parsed = Result.getOrThrow(parseRaindropCsv(csv));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].card).toMatchObject({
      type: "link",
      content: "Example Site",
      url: "https://example.com",
      notes: "A great resource",
      tags: ["design", "tools"],
      folders: ["Design / Tools"],
      isFavorited: true,
      createdAt,
    });
  });
  test("rejects unsafe URLs without dropping the next valid row", () => {
    const csv = [
      "url,title",
      "javascript:alert(1),Bad",
      "https://safe.test,Safe",
    ].join("\n");
    const parsed = Result.getOrThrow(parseRaindropCsv(csv));
    expect(parsed[0].error).toContain("unsafe");
    expect(parsed[0].card).toBeUndefined();
    expect(parsed[1].card?.url).toBe("https://safe.test");
  });
  test("throws when the url column is missing", () => {
    expect(() =>
      Result.getOrThrow(parseRaindropCsv("title,note\nHello,World"))
    ).toThrow("missing a url column");
  });
});
