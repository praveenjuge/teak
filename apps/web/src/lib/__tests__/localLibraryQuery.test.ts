import { describe, expect, test } from "bun:test";
import type { ClientCard } from "../cardTypes";
import { keepNewestLinks, keepSignedLinks } from "../localLibrary/links";
import {
  gridCardOf,
  localAnswer,
  localOffset,
  matchLocal,
  pageOf,
} from "../localLibrary/query";

let saved = 1000;
const card = (fields: Partial<ClientCard> & { id: string }): ClientCard => {
  saved += 1000;
  return {
    aiTags: [],
    appUrl: `https://teak.test/app/c/${fields.id}`,
    createdAt: saved,
    folderIds: [],
    isArchived: false,
    isFavorited: false,
    savedAt: saved,
    tags: [],
    title: fields.id,
    type: "text",
    updatedAt: saved,
    ...fields,
  } as ClientCard;
};

const soup = card({ id: "soup", content: "Tomato soup", tags: ["recipes"] });
const bread = card({
  id: "bread",
  content: "Sourdough",
  isFavorited: true,
  folderIds: ["f1"] as never,
});
const site = card({
  id: "site",
  type: "link",
  url: "https://example.com/a",
  title: "Alpha page",
});
const archived = card({ id: "old", content: "tomato plan", isArchived: true });
const pinned = card({ id: "pin", content: "pinned note", isPinned: true });
const hidden = card({ id: "secret", content: "tomato", tags: ["secret"] });
const all = [soup, bread, site, archived, pinned, hidden];
const ids = (cards: readonly ClientCard[]) => cards.map((entry) => entry.id);

describe("localAnswer", () => {
  test("answers browsing, filters and sorts whole", () => {
    expect(localAnswer({})).toBe("whole");
    expect(localAnswer({ favorited: true, sort: "oldest" })).toBe("whole");
    expect(localAnswer({ q: "type:link tag:x" })).toBe("whole");
    expect(localAnswer({ sort: "title", folder: "f1" })).toBe("whole");
  });

  test("shows its matches first for words, leaves the rest to the server", () => {
    expect(localAnswer({ q: "tomato" })).toBe("first");
    expect(localAnswer({ folderQuery: '"soup"' })).toBe("first");
    expect(localAnswer({ trashed: true })).toBe("server");
    expect(localAnswer({ sort: "opened" })).toBe("server");
    expect(localAnswer({ sort: "relevance", q: "x" })).toBe("first");
    expect(localAnswer({ sort: "relevance" })).toBe("whole");
    expect(localAnswer({ cachedRelevance: true, sort: "relevance" })).toBe(
      "server"
    );
    expect(localAnswer({ sort: "shuffle", shuffleSeed: 4 })).toBe("server");
    expect(localAnswer({ q: "tomato", mode: "semantic" })).toBe("server");
    expect(localAnswer({ q: "folder:Work" })).toBe("server");
    expect(localAnswer({ q: "is:pinned" })).toBe("server");
  });
});

describe("matchLocal", () => {
  test("lists newest first without archived or hidden cards", () => {
    expect(ids(matchLocal(all, {}))).toEqual(["pin", "site", "bread", "soup"]);
    expect(
      ids(matchLocal(all, { excludePinned: true, sort: "oldest" }))
    ).toEqual(["soup", "bread", "site"]);
  });

  test("filters by view, folder, type, tag and words", () => {
    expect(ids(matchLocal(all, { archived: "only" }))).toEqual(["old"]);
    expect(ids(matchLocal(all, { favorited: true }))).toEqual(["bread"]);
    expect(ids(matchLocal(all, { folder: "f1" }))).toEqual(["bread"]);
    expect(ids(matchLocal(all, { type: ["link"] }))).toEqual(["site"]);
    expect(ids(matchLocal(all, { tag: "recipes" }))).toEqual(["soup"]);
    expect(ids(matchLocal(all, { q: "tomato" }))).toEqual(["soup"]);
    expect(ids(matchLocal(all, { q: "#secret" }))).toEqual(["secret"]);
  });

  test("a smart folder's query narrows instead of its membership", () => {
    expect(
      ids(matchLocal(all, { folder: "smart", folderQuery: "type:link" }))
    ).toEqual(["site"]);
  });

  test("orders by title and site", () => {
    expect(ids(matchLocal(all, { sort: "title" }))).toEqual([
      "site",
      "bread",
      "pin",
      "soup",
    ]);
    expect(ids(matchLocal(all, { sort: "site" }))[0]).toBe("site");
  });
});

describe("pages", () => {
  test("pages with local cursors", () => {
    const first = pageOf(all, 0, 4);
    expect(first.pageInfo).toEqual({ hasMore: true, nextCursor: "local:4" });
    expect(localOffset(first.pageInfo.nextCursor)).toBe(4);
    expect(pageOf(all, 4, 4).pageInfo).toEqual({
      hasMore: false,
      nextCursor: null,
    });
    expect(localOffset(null)).toBe(0);
    expect(localOffset("server-cursor")).toBeUndefined();
  });
});

describe("gridCardOf", () => {
  test("keeps a grid tile's fields and an excerpt of long text", () => {
    const long = card({
      id: "long",
      content: "x".repeat(5000),
      notes: "private notes",
      fileUrl: "https://files/a",
      type: "image",
    });
    const tile = gridCardOf(long);
    expect(tile.content).toHaveLength(1200);
    expect(tile.contentIsExcerpt).toBe(true);
    expect(tile).not.toHaveProperty("notes");
    expect(tile).not.toHaveProperty("fileUrl");
    expect(gridCardOf(soup)).toEqual(soup);
  });

  test("a card read again keeps image links that only changed signature", () => {
    const kept = {
      fileUrl: "https://files.test/a/photo.jpg?sig=old",
      isFavorited: false,
      metadata: { imageUrl: "https://files.test/a/og.png?sig=old" },
      tags: ["x"],
    };
    const same = keepSignedLinks(kept, {
      ...kept,
      fileUrl: "https://files.test/a/photo.jpg?sig=new",
      isFavorited: true,
      metadata: { imageUrl: "https://files.test/a/og.png?sig=new" },
    });
    expect(same.keptAny).toBe(true);
    expect(same.value).toEqual({ ...kept, isFavorited: true });

    const replaced = keepSignedLinks(kept, {
      ...kept,
      fileUrl: "https://files.test/b/other.jpg?sig=new",
      metadata: { imageUrl: null as unknown as string },
    });
    expect(replaced.keptAny).toBe(false);
    expect(replaced.value.fileUrl).toBe(
      "https://files.test/b/other.jpg?sig=new"
    );
    expect(replaced.value.metadata.imageUrl).toBeNull();
  });

  test("a card on the page keeps the image link that lasts longest", () => {
    const at = (exp: number) =>
      card({
        id: "photo",
        thumbnailUrl: `https://files.test/a.jpg?exp=${exp}&sig=${exp}`,
      });
    const link = (shown: ClientCard | undefined, next: ClientCard) =>
      keepNewestLinks(shown, next).thumbnailUrl;
    expect(link(at(9), at(5))).toBe(at(9).thumbnailUrl);
    expect(link(at(5), at(9))).toBe(at(9).thumbnailUrl);
    expect(link(undefined, at(5))).toBe(at(5).thumbnailUrl);
  });
});
