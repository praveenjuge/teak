import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { validateImportCard } from "@teak/convex/import/validate";
import { importMaxBytes } from "@teak/convex/shared/importSources";
import { parseInstapaperCsv } from "./instapaper";
import { parseLinkwardenJson } from "./linkwarden";
import { parseMymindCsv } from "./mymind";
import { omnivoreItem, parseOmnivoreJson } from "./omnivore";
import { parsePocketExport } from "./pocket";
import { parseReadwiseCsv } from "./readwise";
import { parseImportSource } from "./sources";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const expectValidCards = (items: ReturnType<typeof parsePocketExport>) => {
  for (const item of items) {
    if (item.card) {
      expect(() => validateImportCard(item.card)).not.toThrow();
    }
  }
};

describe("Pocket", () => {
  test("CSV: titles, pipe tags, archive status, saved date; extra columns ignored", () => {
    const items = parsePocketExport(fixture("pocket.csv"));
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
    const items = parseInstapaperCsv(fixture("instapaper.csv"));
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
    const items = parseReadwiseCsv(fixture("readwise.csv"));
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
    const items = parseMymindCsv(fixture("mymind.csv"));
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
    const items = parseLinkwardenJson(fixture("linkwarden.json"));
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
    const items = parseOmnivoreJson(fixture("omnivore-metadata.json"));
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
    const items = parseImportSource("links", fixture("links.txt"));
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

describe("parseImportSource", () => {
  test("fuzz: truncated files throw or give items, never crash differently", () => {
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
        try {
          const items = parseImportSource(
            mode as keyof typeof sources,
            text.slice(0, cut)
          );
          expectValidCards(items);
        } catch (error) {
          expect(error).toBeInstanceOf(Error);
        }
      }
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
