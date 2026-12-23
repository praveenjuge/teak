import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { validateImportCard } from "@teak/shared/import/validate";
import { Result } from "effect";
import { parseGenericCsv } from "./genericCsv";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/csv/${name}`, import.meta.url), "utf8");

const parse = (name: string) => {
  const items = Result.getOrThrow(parseGenericCsv(fixture(name)));
  for (const item of items) {
    if (item.card) {
      expect(() => validateImportCard(item.card)).not.toThrow();
    }
  }
  return items;
};

describe("parseGenericCsv", () => {
  test("a url-only CSV gives one link per row, titled by its URL", () => {
    const items = parse("minimal.csv");
    expect(items.map((item) => item.card)).toEqual([
      expect.objectContaining({
        type: "link",
        url: "https://example.com/minimal/one",
        content: "https://example.com/minimal/one",
      }),
      expect.objectContaining({ url: "https://example.com/minimal/two" }),
    ]);
    expect(items[0]?.card?.tags).toBeUndefined();
    expect(items[0]?.card?.folders).toBeUndefined();
    expect(items[0]?.card?.createdAt).toBeUndefined();
  });

  test("rows without a usable link go to the report with their row number", () => {
    const items = parse("unsafe-urls.csv");
    expect(items.map((item) => item.error ?? item.card?.url)).toEqual([
      "Row 2: CSV link is unsafe: only http and https links can be imported",
      "Row 3: CSV link is unsafe: only http and https links can be imported",
      "Row 4 has no url",
      "https://example.com/safe",
    ]);
    expect(items[2]?.label).toBe("No link");
  });

  test("an unclosed quote fails its own row and keeps the rows after it", () => {
    const items = Result.getOrThrow(
      parseGenericCsv(
        [
          "url,title",
          '"https://example.com/a,title',
          "https://example.com/b,B",
          "https://example.com/c,C",
        ].join("\n")
      )
    );
    expect(items.map((item) => item.error ?? item.card?.url)).toEqual([
      "This row has a quote that is never closed. Close it, or remove it.",
      "https://example.com/b",
      "https://example.com/c",
    ]);
    expect(items[0]?.label).toBe("Row 2");
  });

  test("text after a closing quote fails the row instead of joining the cell", () => {
    const items = Result.getOrThrow(
      parseGenericCsv(
        ["url,title", '"https://x.test/a,"tail,T', "https://x.test/b,B"].join(
          "\n"
        )
      )
    );
    expect(items.map((item) => item.error ?? item.card?.url)).toEqual([
      "This row has text after a closing quote. Put the whole cell inside the quotes.",
      "https://x.test/b",
    ]);
  });

  test("links with spaces or without a real host go to the report", () => {
    const items = Result.getOrThrow(
      parseGenericCsv(
        [
          "url,title",
          '"https://example.com/a b",Space',
          "https://nohost/,Single word",
          "https://a..b/,Empty label",
          "http://localhost:3000/x,Local",
          "https://192.168.1.4/x,IP",
        ].join("\n")
      )
    );
    expect(items.map((item) => item.error ?? item.card?.url)).toEqual([
      "Row 2: CSV link isn't a valid web address",
      "Row 3: CSV link isn't a valid web address",
      "Row 4: CSV link isn't a valid web address",
      "http://localhost:3000/x",
      "https://192.168.1.4/x",
    ]);
  });
  test("an empty file or a header with no rows is not a CSV export", () => {
    for (const text of ["", "﻿", "\n\n", "url,title\n", " , \n"]) {
      expect(() => Result.getOrThrow(parseGenericCsv(text))).toThrow(
        "This doesn't look like a CSV export"
      );
    }
  });

  test("fuzz: truncated files throw or give valid items", () => {
    const text = fixture("full.csv") + fixture("quoted-newlines.csv");
    for (let cut = 0; cut <= text.length; cut += 3) {
      try {
        for (const item of Result.getOrThrow(
          parseGenericCsv(text.slice(0, cut))
        )) {
          if (item.card) {
            expect(() => validateImportCard(item.card)).not.toThrow();
          } else {
            expect(item.error).toBeString();
          }
        }
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }
    }
  });
});
