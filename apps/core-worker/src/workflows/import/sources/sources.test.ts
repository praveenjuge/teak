import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MAX_IMPORT_CARDS } from "@teak/shared/files/limits";
import { validateImportCard } from "@teak/shared/import/validate";
import { importMaxBytes } from "@teak/shared/importSources";
import { Result } from "effect";
import type { ParsedBookmarkItem } from "./bookmarks";
import { parseInstapaperCsv } from "./instapaper";
import { parseLinkwardenJson } from "./linkwarden";
import { parseMymindCsv } from "./mymind";
import { omnivoreItem, parseOmnivoreJson } from "./omnivore";
import { parsePocketExport } from "./pocket";
import { parseReadwiseCsv } from "./readwise";
import { parseImportSource } from "./sources";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const expectValidCards = (items: ParsedBookmarkItem[]) => {
  for (const item of items) {
    if (item.card) {
      expect(() => validateImportCard(item.card)).not.toThrow();
    }
  }
};

describe("Pocket", () => {
  test("CSV: titles, pipe tags, archive status, saved date; extra columns ignored", () => {
    const items = Result.getOrThrow(parsePocketExport(fixture("pocket.csv")));
    expect(items).toHaveLength(3);
    expect(items[0]?.card).toMatchObject({
      type: "link",
      content: 'Why "Tabs" Win, Mostly',
      url: "https://example.com/tabs",
      tags: ["design", "ux"],
      createdAt: 1_700_000_000_000,
    });
    expect(items[0]?.card?.isArchived).toBeUndefined();
    expect(items[1]?.card?.isArchived).toBe(true);
    expect(items[1]?.card?.tags).toBeUndefined();
    expect(items[2]?.error).toContain("only http and https");
    expectValidCards(items);
  });
});

describe("Instapaper", () => {
  test("Starred, Archive, own folders, JSON tags, selection as a highlight", () => {
    const items = Result.getOrThrow(
      parseInstapaperCsv(fixture("instapaper.csv"))
    );
    expect(items[0]?.card).toMatchObject({
      content: "Starred article",
      isFavorited: true,
      highlights: [{ quote: 'A highlighted, quoted "line"' }],
      tags: ["design", "typography"],
      createdAt: 1_700_000_000_000,
    });
    expect(items[0]?.card?.notes).toBeUndefined();
    expect(items[1]?.card?.highlights).toBeUndefined();
    expect(items[0]?.card?.folders).toBeUndefined();
    expect(items[1]?.card?.isArchived).toBe(true);
    expect(items[2]?.card?.folders).toEqual(["Reading list"]);
    expect(items[3]?.card?.folders).toBeUndefined();
    expect(items[3]?.card?.isArchived).toBeUndefined();
    expect(items[4]?.error).toContain("unsafe");
    expectValidCards(items);
  });
});

describe("Readwise Reader", () => {
  test("skips feed items; archive and shortlist; Python-style tags; BOM and CRLF", () => {
    const items = Result.getOrThrow(parseReadwiseCsv(fixture("readwise.csv")));
    expect(items.map((item) => item.card?.content)).toEqual([
      "Archived essay",
      "Shortlisted",
      "Later",
      "Tagged for shortlist",
    ]);
    expect(items[0]?.card).toMatchObject({
      isArchived: true,
      tags: ["design", "it's fine"],
      createdAt: Date.parse("2024-03-01T10:30:00+00:00"),
    });
    expect(items[1]?.card?.isFavorited).toBe(true);
    expect(items[2]?.card?.tags).toEqual(["later"]);
    expect(items[2]?.card?.isFavorited).toBeUndefined();
    expect(items[3]?.card?.isFavorited).toBe(true);
    expectValidCards(items);
  });
});

describe("mymind", () => {
  test("links, text-only cards as notes, empty cards fail on their own", () => {
    const items = Result.getOrThrow(parseMymindCsv(fixture("mymind.csv")));
    expect(items[0]?.card).toMatchObject({
      type: "link",
      url: "https://example.com/page",
      notes: "Remember this",
      tags: ["design", "inspiration"],
      createdAt: Date.parse("2024-01-05T12:00:00Z"),
    });
    expect(items[1]?.card).toMatchObject({
      type: "text",
      content: "# Grocery idea\n\nBuy figs\nand honey",
      tags: ["food"],
    });
    expect(items[2]?.error).toBe("mymind item has no link or text");
    expectValidCards(items);
  });
});

describe("Linkwarden", () => {
  test("collections become folders with their parents; looped parents stop", () => {
    const items = Result.getOrThrow(
      parseLinkwardenJson(fixture("linkwarden.json"))
    );
    expect(items).toHaveLength(3);
    expect(items[0]?.card).toMatchObject({
      content: "Linkwarden docs",
      notes: "Self-hosted bookmarks",
      tags: ["tools"],
      folders: ["Work"],
      createdAt: Date.parse("2024-02-01T10:00:00.000Z"),
    });
    expect(items[1]?.card?.folders).toEqual(["Work / Design"]);
    expect(items[2]?.card?.folders).toEqual(["Loop B / Loop A"]);
    expectValidCards(items);
  });
});

describe("Omnivore", () => {
  test("a metadata file: labels as tags, Archived state, savedAt", () => {
    const items = Result.getOrThrow(
      parseOmnivoreJson(fixture("omnivore-metadata.json"))
    );
    expect(items[0]?.card).toMatchObject({
      content: "Why tabs win",
      url: "https://example.com/tabs",
      tags: ["design", "Newsletter"],
      isArchived: true,
      createdAt: Date.parse("2024-05-01T09:00:00.000Z"),
    });
    expect(items[1]?.card?.isArchived).toBeUndefined();
    expectValidCards(items);
  });

  test("a highlights file becomes highlights with their notes", () => {
    const item = omnivoreItem(
      { url: "https://example.com/h", savedAt: "2024-05-01T09:00:00Z" },
      "> A highlighted line\n\nMy comment\n\n> Another one\n> on two lines"
    );
    expect(item.card?.highlights).toEqual([
      { quote: "A highlighted line", note: "My comment" },
      { quote: "Another one\non two lines" },
    ]);
    expect(item.card?.notes).toBeUndefined();
    expectValidCards([item]);
  });
});

describe("Text file of links", () => {
  test("one link per line, with or without a title; blank lines skipped, other lines reported", () => {
    const items = Result.getOrThrow(
      parseImportSource("links", fixture("links.txt"))
    );
    expect(items.map((item) => [item.card?.url, item.card?.content])).toEqual([
      ["https://example.com/links/one", "First link"],
      ["https://example.com/links/two", "https://example.com/links/two"],
      ["https://example.com/links/three", "Third | with a pipe"],
      [undefined, undefined],
    ]);
    expect(items[3]).toEqual({
      label: "not a link line",
      error: "Line 6 isn't a link",
    });
    expectValidCards(items);
  });
});

describe("links without https://", () => {
  const links = [
    ["example.com", "https://example.com"],
    ["www.example.co.uk/a?b=c#d", "https://www.example.co.uk/a?b=c#d"],
    ["example.com:8080/x", "https://example.com:8080/x"],
    ["münchen.de/plan", "https://münchen.de/plan"],
    ["xn--mnchen-3ya.de", "https://xn--mnchen-3ya.de"],
    ["http://example.com/kept", "http://example.com/kept"],
  ] as const;

  test("a text file of links takes them", () => {
    const items = Result.getOrThrow(
      parseImportSource("links", links.map(([raw]) => raw).join("\n"))
    );
    expect(items.map((item) => item.card?.url)).toEqual(
      links.map(([, url]) => url)
    );
    expectValidCards(items);
  });

  test("a CSV takes them", () => {
    const items = Result.getOrThrow(
      parseImportSource("csv", `url\n${links.map(([raw]) => raw).join("\n")}`)
    );
    expect(items.map((item) => item.card?.url)).toEqual(
      links.map(([, url]) => url)
    );
    expectValidCards(items);
  });

  test("words, addresses, numbers and other schemes are still refused", () => {
    const others = [
      "todo",
      "someone@example.com",
      "mailto:someone@example.com",
      "javascript:alert(1)",
      "1.2.3",
      "localhost:3000",
      "a..b",
      "example.com and more",
      "/home/notes.txt",
    ];
    const text = Result.getOrThrow(
      parseImportSource("links", ["https://a.test", ...others].join("\n"))
    );
    const csv = Result.getOrThrow(
      parseImportSource("csv", ["url", "https://a.test", ...others].join("\n"))
    );
    for (const items of [text, csv]) {
      expect(items.flatMap((item) => item.card?.url ?? [])).toEqual([
        "https://a.test",
      ]);
      expect(items.filter((item) => item.error)).toHaveLength(others.length);
    }
  });
});

describe("parseImportSource", () => {
  test("fuzz: truncated files are refused or give items, and never throw", () => {
    const sources = {
      pocket: fixture("pocket.csv"),
      instapaper: fixture("instapaper.csv"),
      readwise: fixture("readwise.csv"),
      mymind: fixture("mymind.csv"),
      linkwarden: fixture("linkwarden.json"),
      omnivore: fixture("omnivore-metadata.json"),
      links: fixture("links.txt"),
      csv: fixture("csv/full.csv"),
    } as const;
    for (const [mode, text] of Object.entries(sources)) {
      for (let cut = 0; cut <= text.length; cut += 7) {
        const read = parseImportSource(
          mode as keyof typeof sources,
          text.slice(0, cut)
        );
        if (Result.isSuccess(read)) {
          expectValidCards(read.success);
        }
      }
    }
  });

  test("refuses a file past the item limit, however much of it is left", () => {
    const anchor = '<a href="https://a.test/x">x</a>';
    const many = anchor.repeat(MAX_IMPORT_CARDS + 50);
    const files = {
      bookmarks: `<DL>${many}</DL>`,
      links: "https://a.test/x\n".repeat(MAX_IMPORT_CARDS + 50),
      pocket: `<h1>Unread</h1>${many}`,
    } as const;
    for (const [mode, text] of Object.entries(files)) {
      const read = parseImportSource(mode as keyof typeof files, text);
      expect(Result.isFailure(read) && read.failure._tag).toBe(
        "ImportLimitExceeded"
      );
    }
  });
});

describe("importMaxBytes", () => {
  test("a ZIP gets the source's limit; files read whole stop at 20 MiB", () => {
    expect(importMaxBytes("omnivore", "Export.ZIP")).toBe(5 * 1024 ** 3);
    expect(importMaxBytes("omnivore", "metadata_0_to_20.json")).toBe(
      20 * 1024 ** 2
    );
    expect(importMaxBytes("pocket", "part_000000.csv")).toBe(20 * 1024 ** 2);
  });
});
