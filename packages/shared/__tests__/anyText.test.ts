import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomOf } from "../testing/random";

/**
 * Every exported function here that takes one text, found by its signature,
 * so a new one is tried without a test of its own. Whatever the text, it
 * answers quickly, doesn't throw, and never cuts a character in half. (i18n takes
 * our own messages, not any text.)
 */
const ROOT = join(import.meta.dir, "..");
const ONE_TEXT = /^export const (\w+) = \(\w+: string\)/gmu;
/** These refuse a text by throwing, or take one of our own addresses. */
const REFUSES =
  /^(?:assert|validate|check|workosResourcesFor$|billingReturnUrls$)/u;
const PIECES = [
  "# ",
  "- ",
  "> ",
  "```",
  "`",
  "**",
  "_",
  "[",
  "[^",
  "](",
  ")",
  "[[",
  "|teak:",
  "]]",
  "|",
  "\\",
  "&amp;",
  "&#x1F600;",
  "<b>",
  "<!--",
  "https://a.example/",
  "?q=",
  "#",
  "%",
  "%E0%A4%A",
  "%00",
  "..",
  "/",
  ":",
  "@",
  "::1",
  "127.0.0.1",
  "tag:",
  "is:",
  '"',
  "'",
  "-",
  "(",
  "{",
  "}",
  "\n",
  "\r\n",
  "\t",
  " ",
  "\u00a0",
  "\u200b",
  "\u0000",
  "word",
  "Ünï",
  "ı",
  "İ",
  "ß",
  "日本",
  "العربية",
  "👩‍👩‍👧",
  "1",
  ",",
  ".",
  "€",
  "$",
];
const LONE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
/** Far above any of them, for a busy machine; a runaway pattern takes minutes. */
const SLOW_MS = 3000;

const { chance, pick } = randomOf(5);
const texts = [
  "",
  " ",
  ...Array.from({ length: 300 }, () => {
    let text = pick(PIECES);
    while (chance(0.85)) {
      text += pick(PIECES);
    }
    return text;
  }),
  ...PIECES.map((piece) => piece.repeat(8000 / piece.length)),
  // Deep enough to run a parser that calls itself out of stack.
  "> ".repeat(10_000),
];

const files = [...new Bun.Glob("*/**/*.ts").scanSync(ROOT)].filter(
  (file) => !/__tests__|i18n|testing|node_modules|\.d\.ts|\.test\./u.test(file)
);
const found = files.flatMap((file) =>
  Array.from(
    readFileSync(join(ROOT, file), "utf8").matchAll(ONE_TEXT),
    ([, name]) => ({ file, name })
  )
);

describe("functions that take any text", () => {
  test("are found", () => {
    expect(found.length).toBeGreaterThan(40);
  });
  for (const { file, name } of found) {
    test(`${name} (${file})`, async () => {
      const run = (await import(join(ROOT, file)))[name] as (
        text: string
      ) => unknown;
      const wrong: string[] = [];
      for (const text of texts) {
        const said = `${JSON.stringify(text).slice(0, 80)} (${text.length})`;
        const start = performance.now();
        try {
          const answer = run(text);
          if (
            typeof answer === "string" &&
            LONE.test(answer) &&
            !LONE.test(text)
          ) {
            wrong.push(`${said} cut a character`);
          }
        } catch (error) {
          if (!REFUSES.test(name)) {
            wrong.push(`${said} threw ${String(error).slice(0, 80)}`);
          }
        }
        const took = performance.now() - start;
        if (took > SLOW_MS) {
          wrong.push(`${said} took ${Math.round(took)} ms`);
        }
      }
      expect(wrong).toEqual([]);
    });
  }
});
