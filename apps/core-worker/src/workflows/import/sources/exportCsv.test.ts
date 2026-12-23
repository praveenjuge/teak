import { describe, expect, test } from "bun:test";
import { buildCardsCsv, CSV_COLUMNS, csvCell } from "@teak/shared/export/csv";
import {
  type SerializedCard,
  toDualTimestamp,
} from "@teak/shared/export/serialize";
import { Result } from "effect";
import { parseCsvRows } from "./csv";

const card = (overrides: Partial<SerializedCard> = {}): SerializedCard => ({
  id: "card_1",
  type: "link",
  content: "Saved page",
  url: "https://example.com/a?b=1&c=2",
  tags: ["design"],
  aiTags: ["ui", "web"],
  folders: ["Reading"],
  isFavorited: false,
  isArchived: false,
  isHidden: false,
  isPinned: false,
  createdAt: toDualTimestamp(Date.UTC(2026, 9, 1)),
  savedAt: toDualTimestamp(Date.UTC(2026, 9, 1)),
  updatedAt: toDualTimestamp(Date.UTC(2026, 9, 2)),
  ...overrides,
});

const guarded = (value: string) =>
  /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;

const parse = (csv: string) => {
  expect(csv.startsWith("﻿")).toBe(true);
  return Result.getOrThrow(parseCsvRows(csv.slice(1)));
};

const seeded = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
};

const PIECES = [
  '"',
  ",",
  "\r\n",
  "\n",
  "\r",
  "=",
  "+",
  "-",
  "@",
  "\t",
  " ",
  "'",
  "a",
  "Z",
  "😀",
  "👩‍👩‍👧",
  "مرحبا",
  "日本語",
  "<script>",
  '=HYPERLINK("http://x")',
  "​",
];

const randomText = (random: () => number) => {
  let text = "";
  const length = Math.floor(random() * 12);
  for (let index = 0; index < length; index++) {
    text += PIECES[Math.floor(random() * PIECES.length)];
  }
  return text;
};

describe("buildCardsCsv", () => {
  test("writes a BOM, a header and CRLF rows", () => {
    const csv = buildCardsCsv([card()]);
    expect(csv.startsWith('﻿"id","type","title"')).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    const rows = parse(csv);
    expect(rows[0]).toEqual([...CSV_COLUMNS]);
    expect(rows[1]).toEqual([
      "card_1",
      "link",
      "",
      "https://example.com/a?b=1&c=2",
      "Saved page",
      "",
      "design",
      "ui, web",
      "",
      "Reading",
      "false",
      "false",
      "false",
      "2026-10-01T00:00:00.000Z",
      "",
      "",
      "",
    ]);
  });
  test("guards cells a spreadsheet would run as formulas", () => {
    const cases: [string, string][] = [
      ["=1+1", '"\'=1+1"'],
      ['=HYPERLINK("http://x","y")', '"\'=HYPERLINK(""http://x"",""y"")"'],
      ["+1", '"\'+1"'],
      ["\r=1", '"\'\r=1"'],
      ["a=1", '"a=1"'],
    ];
    for (const [value, written] of cases) {
      expect(csvCell(value)).toBe(written);
    }
  });
  test("fuzz: every row parses back to its cells", () => {
    const random = seeded(11);
    const cards: SerializedCard[] = [];
    for (let index = 0; index < 300; index++) {
      cards.push(
        card({
          id: `card_${index}`,
          metadataTitle: randomText(random),
          content: randomText(random),
          notes: randomText(random),
          aiSummary: randomText(random),
          url: `https://example.com/${index}`,
        })
      );
    }
    const rows = parse(buildCardsCsv(cards));
    expect(rows).toHaveLength(cards.length + 1);
    for (const [index, source] of cards.entries()) {
      const row = rows[index + 1] ?? [];
      expect(row).toHaveLength(CSV_COLUMNS.length);
      expect(row[2]).toBe(guarded(source.metadataTitle ?? ""));
      expect(row[4]).toBe(guarded(source.content));
      expect(row[5]).toBe(guarded(source.notes ?? ""));
      expect(row[8]).toBe(guarded(source.aiSummary ?? ""));
      for (const cell of row) {
        expect(/^[=+\-@\t\r]/.test(cell)).toBe(false);
      }
    }
  });
});
