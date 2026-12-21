import { describe, expect, test } from "bun:test";
import {
  clipAccessibleTitle,
  getCardAccessibleLabel,
  MAX_ACCESSIBLE_TITLE_LENGTH,
} from "../cardAccessibleLabel";

const t = ((key: string, values: { title?: string; type: string }) =>
  key === "titled"
    ? `${values.type}: ${values.title}`
    : `${values.type} card`) as unknown as Parameters<
  typeof getCardAccessibleLabel
>[1];
const linkTitle = ((key: string) => key) as unknown as Parameters<
  typeof getCardAccessibleLabel
>[2];

const note = (content: string) =>
  getCardAccessibleLabel(
    { content, type: "text" } as Parameters<typeof getCardAccessibleLabel>[0],
    t,
    linkTitle
  );

describe("card accessible label", () => {
  test("names a note a tile shows whole with every word on it", () => {
    const meeting =
      "Meeting notes: move the onboarding checklist into the empty state, keep the import button visible, revisit search ranking next sprint.";
    expect(note(meeting)).toBe(`text: ${meeting}`);
  });

  test("cuts a long title after a whole word, never inside one", () => {
    const long = `${"Save links, images, videos, voice memos, PDFs, colors, and notes. ".repeat(4)}`;
    const clipped = clipAccessibleTitle(long);
    expect(Array.from(clipped).length).toBeLessThanOrEqual(
      MAX_ACCESSIBLE_TITLE_LENGTH
    );
    expect(clipped.endsWith("…")).toBe(true);
    // The cut lands where a word ended in the title.
    const kept = clipped.slice(0, -1);
    expect(long.startsWith(kept)).toBe(true);
    expect(long.charAt(kept.length)).toMatch(/[\s,.]/);
    expect(clipped).not.toMatch(/[\s,.]…$/);
  });

  test("cuts text without spaces at the limit", () => {
    const japanese = "保存".repeat(120);
    const clipped = clipAccessibleTitle(japanese);
    expect(Array.from(clipped)).toHaveLength(MAX_ACCESSIBLE_TITLE_LENGTH);
    expect(clipped.endsWith("…")).toBe(true);
  });

  test("never splits an emoji", () => {
    const emoji = "🌿".repeat(200);
    const clipped = clipAccessibleTitle(emoji);
    expect(clipped).not.toContain("\uFFFD");
    expect(Array.from(clipped.slice(0, -1)).every((c) => c === "🌿")).toBe(
      true
    );
  });

  test("counts emoji as one character when choosing where to cut", () => {
    const title = `${"🌿".repeat(50)} ${"a".repeat(150)}`;
    const clipped = clipAccessibleTitle(title);
    expect(Array.from(clipped)).toHaveLength(MAX_ACCESSIBLE_TITLE_LENGTH);
  });

  test("keeps a title of exactly the limit and cuts one a character longer", () => {
    const exact = "a".repeat(MAX_ACCESSIBLE_TITLE_LENGTH);
    expect(clipAccessibleTitle(exact)).toBe(exact);
    const over = `${exact}b`;
    expect(clipAccessibleTitle(over)).toBe(
      `${"a".repeat(MAX_ACCESSIBLE_TITLE_LENGTH - 1)}…`
    );
  });

  test("never splits an emoji built from several code points", () => {
    const family = "👨‍👩‍👧";
    const clipped = clipAccessibleTitle(family.repeat(200));
    expect(clipped).toBe(`${family.repeat(MAX_ACCESSIBLE_TITLE_LENGTH - 1)}…`);
  });

  test("a long note's label carries the cut title", () => {
    const sentence = "Save links, images, videos, voice memos, and notes. ";
    const long = sentence.repeat(6).trim();
    expect(note(long)).toBe(`text: ${clipAccessibleTitle(long)}`);
    expect(note(long)).not.toBe(`text: ${long}`);
    expect(note(long).endsWith("notes…")).toBe(true);
  });

  test("cuts a very long title like a short one", () => {
    const huge = "word ".repeat(100_000);
    const clipped = clipAccessibleTitle(huge);
    expect(clipped).toBe(clipAccessibleTitle("word ".repeat(40)));
    expect(clipped).toBe(`${"word ".repeat(30)}word…`);
  });

  test("names a card with no title by its kind", () => {
    expect(note("")).toBe("text card");
  });
});
