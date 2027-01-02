import { describe, expect, test } from "bun:test";
import { leavesOf, paragraph, text } from "../note/note";
import {
  isLiteral,
  hasSameMarkdownMeaning,
  noteMarkdown,
  openNote,
} from "../note/noteMarkdown";
import { randomOf } from "@teak/shared/testing/random";

/**
 * Notes put together at random from Markdown's own signs and people's odd
 * characters. Opening one and saving it untouched must keep its meaning, and
 * doing so again must change nothing: that's how a stray backslash or a lost
 * line shows, whatever the characters.
 */
const PIECES = [
  "# ",
  "- ",
  "- [ ] ",
  "- [x] ",
  "1. ",
  "> ",
  "```\n",
  "`",
  "**",
  "*",
  "_",
  "~~",
  "[",
  "]",
  "(",
  ")",
  "[link](https://a.example/b_c?d=1&e=2)",
  "https://a.example/a_b_c",
  "[[card:abc123]]",
  "| a | b |\n| - | - |\n| 1 | 2 |\n",
  "|",
  "\\",
  "&",
  "&amp;",
  "<",
  ">",
  "<b>",
  "<!-- -->",
  "!",
  "=",
  "---\n",
  "\n",
  "\n\n",
  "  ",
  "\t",
  " ",
  "word",
  "Ünï",
  "日本",
  "👩‍👩‍👧",
  "\u200b",
  "1",
  ".",
  "+",
  "$",
  "#tag",
];
const NOTES = Number(process.env.NOTES ?? 3000);

describe("random notes", () => {
  test("open and save without changing", () => {
    const { chance, pick } = randomOf(Number(process.env.SEED ?? 7));
    const wrong: string[] = [];
    for (let at = 0; at < NOTES && wrong.length < 12; at += 1) {
      let source = "";
      while (source.length === 0 || chance(0.88)) {
        source += pick(PIECES);
      }
      const saved = noteMarkdown(openNote(source));
      const again = noteMarkdown(openNote(saved));
      if (!hasSameMarkdownMeaning(source, saved)) {
        wrong.push(`meaning: ${JSON.stringify([source, saved])}`);
      } else if (again !== saved) {
        wrong.push(`again: ${JSON.stringify([source, saved, again])}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("read back what was typed", () => {
    const { chance, pick } = randomOf(Number(process.env.SEED ?? 8));
    const wrong: string[] = [];
    for (let at = 0; at < NOTES && wrong.length < 12; at += 1) {
      let typed = "";
      while (typed.trim().length === 0 || chance(0.8)) {
        typed += pick(PIECES).replaceAll("\n", "");
      }
      const saved = noteMarkdown([paragraph([text(typed)])]);
      const opened = openNote(saved);
      const read = leavesOf(opened)
        .flatMap(({ inline }) => inline)
        .map((one) => ("text" in one ? one.text : `<${one.type}>`))
        .join("")
        .replaceAll("\u00a0", " ");
      if (read !== typed || isLiteral(opened)) {
        wrong.push(JSON.stringify([typed, saved, read, isLiteral(opened)]));
      }
    }
    expect(wrong).toEqual([]);
  });
});
