import { describe, expect, test } from "bun:test";
import { buildBookmarksHtml, escapeHtml } from "@teak/shared/export/bookmarks";
import {
  type SerializedCard,
  toDualTimestamp,
} from "@teak/shared/export/serialize";
import { Result } from "effect";
import { parseBookmarksHtml } from "./bookmarks";

const link = (overrides: Partial<SerializedCard> = {}): SerializedCard => ({
  id: "card_1",
  type: "link",
  content: "https://example.com",
  url: "https://example.com",
  tags: [],
  aiTags: [],
  folders: [],
  isFavorited: false,
  isArchived: false,
  isHidden: false,
  isPinned: false,
  createdAt: toDualTimestamp(1_700_000_000_000),
  savedAt: toDualTimestamp(1_700_000_000_000),
  updatedAt: toDualTimestamp(1_700_000_500_000),
  ...overrides,
});

const seeded = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
};

const PIECES = [
  "<",
  ">",
  "&",
  '"',
  "'",
  "&amp;",
  "</A>",
  "</DL>",
  "<script>",
  "<H3>",
  "a",
  "😀",
  "مرحبا",
  "日本語",
  " ",
];

describe("buildBookmarksHtml", () => {
  test("writes only link cards with a safe web URL", () => {
    const html = buildBookmarksHtml([
      link({ id: "a", url: "https://a.example", metadataTitle: "A" }),
      link({ id: "b", type: "text", url: "https://b.example" }),
      link({ id: "c", url: "javascript:alert(1)", metadataTitle: "C" }),
      link({ id: "d", url: undefined, metadataTitle: "D" }),
    ]);
    const parsed = Result.getOrThrow(parseBookmarksHtml(html));
    expect(parsed.map((item) => item.card?.url)).toEqual(["https://a.example"]);
    expect(html).not.toContain("javascript:");
  });
  test("escapes titles, folder names, and URLs", () => {
    const html = buildBookmarksHtml([
      link({
        url: 'https://x.example/?q="a"&b=<c>',
        metadataTitle: '<script>alert("x")</script> & co',
        folders: ['</DL><script>alert(1)</script>"'],
        tags: ['"><img src=x>'],
      }),
    ]);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    const [item] = Result.getOrThrow(parseBookmarksHtml(html));
    expect(item?.card?.content).toBe('<script>alert("x")</script> & co');
    expect(item?.card?.url).toBe('https://x.example/?q="a"&b=<c>');
    expect(item?.card?.folders).toEqual(['</DL><script>alert(1)</script>"']);
    expect(item?.card?.tags).toEqual(['"><img src=x>']);
  });
  test("fuzz: escaped text parses back unchanged", () => {
    const random = seeded(7);
    for (let round = 0; round < 200; round++) {
      let text = "";
      const length = 1 + Math.floor(random() * 10);
      for (let index = 0; index < length; index++) {
        text += PIECES[Math.floor(random() * PIECES.length)];
      }
      const title = text.replace(/\s+/g, " ").trim() || "x";
      const html = buildBookmarksHtml([
        link({ metadataTitle: title, folders: [title] }),
      ]);
      const parsed = Result.getOrThrow(parseBookmarksHtml(html));
      expect(parsed).toHaveLength(1);
      expect(parsed[0]?.card?.content).toBe(title);
      expect(parsed[0]?.card?.folders).toEqual([title]);
      expect(escapeHtml(title)).not.toMatch(/[<>"']/);
    }
  });
});
