import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Result } from "effect";
import {
  detectCsvDelimiter,
  parseCsvRecords,
  parseCsvRows,
  readCsvTable,
  strictCsvRows,
} from "./csv";
import { cleanTags, folderPath, parseSourceDate } from "./sourceItems";

describe("shared CSV reader", () => {
  const cases: [string, string[][]][] = [
    [
      "a,b\n1,2",
      [
        ["a", "b"],
        ["1", "2"],
      ],
    ],
    [
      "a,b\r\n1,2\r\n",
      [
        ["a", "b"],
        ["1", "2"],
      ],
    ],
    ['"x, y","say ""hi"""', [["x, y", 'say "hi"']]],
    ['"line\none",2', [["line\none", "2"]]],
    [
      "a,b\n\n1,2",
      [
        ["a", "b"],
        ["1", "2"],
      ],
    ],
  ];
  for (const [input, rows] of cases) {
    test(`parses ${JSON.stringify(input)}`, () => {
      expect(Result.getOrThrow(parseCsvRows(input))).toEqual(rows);
    });
  }

  test("a quote only opens a quoted cell at the start of the cell", () => {
    expect(Result.getOrThrow(parseCsvRows('a,5" screen,b\n1,2,3'))).toEqual([
      ["a", '5" screen', "b"],
      ["1", "2", "3"],
    ]);
  });

  test("a closed multi-line cell before an unclosed quote stays one row", () => {
    const records = Result.getOrThrow(parseCsvRecords('a,"x\ny"\n\n"b\nc,d'));
    expect(records.rows).toEqual([["a", "x\ny"], ["b"], ["c", "d"]]);
    expect(records.numbers).toEqual([1, 3, 4]);
    expect([...records.problems]).toEqual([[1, "unclosed_quote"]]);
  });

  test("many stray quotes each end at their line, in bounded work", () => {
    const records = Result.getOrThrow(
      parseCsvRecords(`h\n${'"x\n'.repeat(5001)}`)
    );
    expect(records.rows).toHaveLength(5002);
    expect(records.rows[1]).toEqual(["x"]);
    expect(records.rows[5001]).toEqual(["x"]);
    expect(records.problems.get(5001)).toBe("unclosed_quote");
  });

  test("an unclosed quote doesn't swallow a next row that opens with a quote", () => {
    const records = Result.getOrThrow(
      parseCsvRecords(
        'url,title\n"https://e.test/a,Broken\n"https://e.test/b",B\n"https://e.test/c",C'
      )
    );
    expect(records.rows).toEqual([
      ["url", "title"],
      ["https://e.test/a,Broken"],
      ["https://e.test/b", "B"],
      ["https://e.test/c", "C"],
    ]);
    expect([...records.problems]).toEqual([[1, "unclosed_quote"]]);
  });

  test("reads semicolon and tab separators, and detects them from the header", () => {
    expect(
      Result.getOrThrow(parseCsvRows('a;"b;c"\n1;2', { delimiter: ";" }))
    ).toEqual([
      ["a", "b;c"],
      ["1", "2"],
    ]);
    expect(detectCsvDelimiter("url,title")).toBe(",");
    expect(detectCsvDelimiter("\n\nurl;title;tags")).toBe(";");
    expect(detectCsvDelimiter("url\ttitle")).toBe("\t");
    expect(detectCsvDelimiter('"a,b";c')).toBe(";");
    expect(detectCsvDelimiter("url")).toBe(",");
    expect(detectCsvDelimiter("url;title,x")).toBe(",");
  });

  test("matches columns by name, ignoring case and order; strips a BOM", () => {
    const table = Result.getOrThrow(
      readCsvTable("﻿Title,URL,Extra\nA,https://a.test,x\n\n")
    );
    expect(table.has("url")).toBe(true);
    expect(table.has("missing")).toBe(false);
    expect(table.rows).toHaveLength(1);
    expect(table.cell(table.rows[0] ?? [], "title")).toBe("A");
    expect(table.cell(table.rows[0] ?? [], "missing")).toBe("");
  });

  test("refuses more than 256 columns or 10,000 rows", () => {
    expect(() => Result.getOrThrow(parseCsvRows(",".repeat(256)))).toThrow(
      "too many columns"
    );
    expect(() => Result.getOrThrow(parseCsvRows("a\n".repeat(10_002)))).toThrow(
      "exceeds 10,000 rows"
    );
    expect(
      Result.getOrThrow(parseCsvRows("a\n".repeat(10_002), { maxRows: 20_000 }))
    ).toHaveLength(10_002);
  });
});

describe("source item helpers", () => {
  test("cleanTags trims, dedupes, drops blanks and long tags, caps at 50", () => {
    expect(cleanTags([" a ", "a", "", "x".repeat(65), "b"])).toEqual([
      "a",
      "b",
    ]);
    expect(cleanTags([])).toBeUndefined();
    expect(
      cleanTags(Array.from({ length: 80 }, (_, i) => `t${i}`))
    ).toHaveLength(50);
  });

  test("folderPath keeps the deepest folders of a path too long for one name", () => {
    const name = folderPath([
      "a".repeat(200),
      "b".repeat(100),
      "Fonts",
      "Serif",
    ]);
    expect(name).toBe(`… / ${"b".repeat(100)} / Fonts / Serif`);
    expect(folderPath(["x".repeat(400)])).toBe("x".repeat(300));
    expect(Array.from(folderPath(["a", "😀".repeat(400)]) ?? "")).toHaveLength(
      300
    );
  });

  test("parseSourceDate reads seconds, milliseconds and ISO-like dates", () => {
    expect(parseSourceDate("1700000000")).toBe(1_700_000_000_000);
    expect(parseSourceDate(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(parseSourceDate("2024-03-01 10:30:00+00:00")).toBe(
      Date.parse("2024-03-01T10:30:00+00:00")
    );
    expect(parseSourceDate("2024-01-02 10:00:00+00")).toBe(
      Date.UTC(2024, 0, 2, 10)
    );
    expect(parseSourceDate("2024-01-02 10:00:00 UTC")).toBe(
      Date.UTC(2024, 0, 2, 10)
    );
    expect(parseSourceDate("2024-01-02 10:00:00 -0500")).toBe(
      Date.UTC(2024, 0, 2, 15)
    );
    expect(parseSourceDate("not a date")).toBeUndefined();
    expect(parseSourceDate("0")).toBeUndefined();
    expect(parseSourceDate("")).toBeUndefined();
  });
});

describe("strict CSV first", () => {
  const fixtures = join(import.meta.dir, "fixtures");
  const files = [
    ...readdirSync(join(fixtures, "csv")).map((name) => join("csv", name)),
    ...readdirSync(fixtures).filter((name) => name.endsWith(".csv")),
  ];

  test.each(files)("%s reads strictly, as the lenient reader does", (file) => {
    const text = readFileSync(join(fixtures, file), "utf8").replace(
      /^\uFEFF/u,
      ""
    );
    const strict = Result.getOrThrow(
      strictCsvRows(text, detectCsvDelimiter(text), 10_000)
    );
    expect(strict).toEqual(
      Result.getOrThrow(
        parseCsvRecords(text, {
          delimiter: detectCsvDelimiter(text),
        })
      ).rows
    );
  });

  test("a file that isn't RFC 4180 falls back to the lenient reader", () => {
    for (const text of [
      'title,url\nA 5" screen,https://a.example.com\n',
      'title,url\n"Quoted" tail,https://a.example.com\n',
      'title,url\n"https://a,x\n"https://b",y\n',
    ]) {
      expect(Result.getOrThrow(strictCsvRows(text, ",", 10_000))).toBeNull();
      expect(Result.getOrThrow(parseCsvRows(text))).toEqual(
        Result.getOrThrow(parseCsvRecords(text)).rows
      );
    }
  });
});
