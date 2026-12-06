import { describe, expect, it, test } from "bun:test";
import type { Doc, TableName } from "../model";
import {
  applyQuoteDisplayFormatting,
  normalizeQuoteContent,
} from "../quoteFormatting";

const testDoc = <T extends TableName>(
  _table: T,
  fields: Partial<Doc<T>>
): Doc<T> => fields as Doc<T>;

describe("applyQuoteDisplayFormatting", () => {
  describe("applyQuoteDisplayFormatting", () => {
    test("normalizes non-quote cards when quotes are removed", () => {
      const card = testDoc("cards", { type: "text", content: "'Hello'" });
      const result = applyQuoteDisplayFormatting(card);
      expect(result.content).toBe("Hello");
    });

    test("returns same card when no formatting is needed", () => {
      const card = testDoc("cards", { type: "text", content: "Hello" });
      const result = applyQuoteDisplayFormatting(card);
      expect(result).toBe(card);
    });

    test("formats quote cards with empty or whitespace-only bodies", () => {
      expect(normalizeQuoteContent("")).toEqual({
        text: "",
        removedQuotes: false,
      });
      expect(normalizeQuoteContent("   ")).toEqual({
        text: "   ",
        removedQuotes: false,
      });
      expect(normalizeQuoteContent('""')).toEqual({
        text: "",
        removedQuotes: true,
      });
    });

    test("keeps attribution after closing quotes", () => {
      expect(normalizeQuoteContent('"Be curious." — Ada Lovelace')).toEqual({
        text: "Be curious. — Ada Lovelace",
        removedQuotes: true,
      });
      expect(normalizeQuoteContent('"Ship it." (Teak)')).toEqual({
        text: "Ship it. (Teak)",
        removedQuotes: true,
      });
    });

    test("formats quote-typed cards even when quotes were already stripped", () => {
      const card = testDoc("cards", {
        type: "quote",
        content: '"Still wrapped"',
      });
      expect(applyQuoteDisplayFormatting(card).content).toBe("Still wrapped");
    });
  });
});

describe("normalizeQuoteContent", () => {
  describe("basic quote removal", () => {
    it("should remove double quotes", () => {
      const result = normalizeQuoteContent('"Hello world"');
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should remove single quotes", () => {
      const result = normalizeQuoteContent("'Hello world'");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should remove backticks", () => {
      const result = normalizeQuoteContent("`Hello world`");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should remove fancy double quotes", () => {
      const result = normalizeQuoteContent("\u201CHello world\u201D");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should remove fancy single quotes", () => {
      const result = normalizeQuoteContent("\u2018Hello world\u2019");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should remove guillemets", () => {
      const result = normalizeQuoteContent("«Hello world»");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should remove Japanese-style quotes", () => {
      const result = normalizeQuoteContent("「Hello world」");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should remove corner brackets", () => {
      const result = normalizeQuoteContent("〈Hello world〉");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });
  });

  describe("with trailing punctuation", () => {
    it("should preserve trailing punctuation after closing quote", () => {
      const result = normalizeQuoteContent('"Hello world".');
      expect(result.text).toBe("Hello world.");
      expect(result.removedQuotes).toBe(true);
    });

    it("keeps the quotes when a comma and speaker tag follow", () => {
      const result = normalizeQuoteContent('"Hello world", he said');
      expect(result.text).toBe('"Hello world", he said');
      expect(result.removedQuotes).toBe(false);
    });

    it("should preserve trailing exclamation", () => {
      const result = normalizeQuoteContent('"Hello world"!');
      expect(result.text).toBe("Hello world!");
    });

    it("should preserve trailing question mark", () => {
      const result = normalizeQuoteContent('"Hello world"?');
      expect(result.text).toBe("Hello world?");
    });

    it("should preserve multiple trailing punctuation marks", () => {
      const result = normalizeQuoteContent('"Hello world"...');
      expect(result.text).toBe("Hello world...");
    });

    it("should preserve ellipsis", () => {
      const result = normalizeQuoteContent('"Hello world"…');
      expect(result.text).toBe("Hello world…");
    });
  });

  describe("with trailing attribution", () => {
    it("should preserve em dash attribution", () => {
      const result = normalizeQuoteContent('"Hello world" — Author');
      expect(result.text).toBe("Hello world — Author");
    });

    it("should preserve en dash attribution", () => {
      const result = normalizeQuoteContent('"Hello world" - Author');
      expect(result.text).toBe("Hello world - Author");
    });

    it("should preserve horizontal bar attribution", () => {
      const result = normalizeQuoteContent('"Hello world" ― Author');
      expect(result.text).toBe("Hello world ― Author");
    });

    it("should preserve tilde attribution", () => {
      const result = normalizeQuoteContent('"Hello world" ~ Author');
      expect(result.text).toBe("Hello world ~ Author");
    });

    it("should preserve parenthetical attribution", () => {
      const result = normalizeQuoteContent('"Hello world" (Author)');
      expect(result.text).toBe("Hello world (Author)");
    });

    it("should preserve bracketed attribution", () => {
      const result = normalizeQuoteContent('"Hello world" [Author]');
      expect(result.text).toBe("Hello world [Author]");
    });

    it("should preserve curly brace attribution", () => {
      const result = normalizeQuoteContent('"Hello world" {Author}');
      expect(result.text).toBe("Hello world {Author}");
    });
  });

  describe("nested quotes", () => {
    it("should remove nested double quote layers", () => {
      const result = normalizeQuoteContent('""Hello world""');
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should remove nested single quote layers", () => {
      const result = normalizeQuoteContent("''Hello world''");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should remove mixed quote layers", () => {
      const result = normalizeQuoteContent("'\"Hello world\"'");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should remove triple nested quotes", () => {
      const result = normalizeQuoteContent('"""Hello world"""');
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });
  });

  describe("asymmetric quotes", () => {
    it("should remove corner bracket style", () => {
      const result = normalizeQuoteContent("『Hello world』");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should remove angle bracket style", () => {
      const result = normalizeQuoteContent("《Hello world》");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });
  });

  describe("edge cases", () => {
    it("should return original for null input", () => {
      const result = normalizeQuoteContent(null);
      expect(result.text).toBe("");
      expect(result.removedQuotes).toBe(false);
    });

    it("should return original for undefined input", () => {
      const result = normalizeQuoteContent(undefined);
      expect(result.text).toBe("");
      expect(result.removedQuotes).toBe(false);
    });

    it("should return original for single character", () => {
      const result = normalizeQuoteContent("a");
      expect(result.text).toBe("a");
      expect(result.removedQuotes).toBe(false);
    });

    it("should return original for unmatched opening quote", () => {
      const result = normalizeQuoteContent('"Hello world');
      expect(result.text).toBe('"Hello world');
      expect(result.removedQuotes).toBe(false);
    });

    it("should return original for unmatched closing quote", () => {
      const result = normalizeQuoteContent('Hello world"');
      expect(result.text).toBe('Hello world"');
      expect(result.removedQuotes).toBe(false);
    });

    it("should trim whitespace before processing", () => {
      const result = normalizeQuoteContent('  "Hello world"  ');
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(true);
    });

    it("should handle text without quotes", () => {
      const result = normalizeQuoteContent("Hello world");
      expect(result.text).toBe("Hello world");
      expect(result.removedQuotes).toBe(false);
    });

    it("should handle quotes with internal quotes", () => {
      const result = normalizeQuoteContent('"He said \\"hello\\" to me"');
      expect(result.text).toBe('He said \\"hello\\" to me');
      expect(result.removedQuotes).toBe(true);
    });
  });

  describe("complex real-world examples", () => {
    it("should handle French guillemets with punctuation", () => {
      const result = normalizeQuoteContent("« Bonjour le monde », dit-il.");
      expect(result.text).toBe("« Bonjour le monde », dit-il.");
      expect(result.removedQuotes).toBe(false);
    });

    it("should handle nested decorative quotes", () => {
      const result = normalizeQuoteContent("「『Hello world』」");
      expect(result.text).toBe("Hello world");
    });

    it.each([
      '"Yes" and "No"',
      "`npm i` then `bun dev`",
      "'a' vs 'b'",
      '"key": "value"',
      "\u201CYes\u201D and \u201CNo\u201D",
    ])("keeps %s whole: its outer marks belong to two quotes", (text) => {
      expect(normalizeQuoteContent(text)).toEqual({
        text,
        removedQuotes: false,
      });
    });

    it.each([
      ['"He called it "fast" and "safe"."', 'He called it "fast" and "safe".'],
      [
        "\u201CHe said \u201Cyes\u201D and \u201Cno\u201D\u201D",
        "He said \u201Cyes\u201D and \u201Cno\u201D",
      ],
    ])("strips the wrapper around nested quotes in %s", (text, expected) => {
      expect(normalizeQuoteContent(text)).toEqual({
        text: expected,
        removedQuotes: true,
      });
    });

    it("strips quotes around text with an apostrophe", () => {
      expect(normalizeQuoteContent("'It's fine' — Ada").text).toBe(
        "It's fine — Ada"
      );
    });
  });

  describe("Markdown blockquotes", () => {
    test.each([
      ["> e2e1206 a quote", "e2e1206 a quote"],
      ["> a\n> b", "a\nb"],
      [">a\n>\n>   b", "a\n\n  b"],
      ["   > indented up to three spaces", "indented up to three spaces"],
      ["> a\n\n> b", "a\n\nb"],
      ["> > nested", "nested"],
    ])("drops every marker of %j", (content, text) => {
      expect(normalizeQuoteContent(content)).toEqual({
        text,
        removedQuotes: false,
      });
    });

    test("then drops the quote marks inside", () => {
      expect(normalizeQuoteContent('> "Be curious." — Ada')).toEqual({
        text: "Be curious. — Ada",
        removedQuotes: true,
      });
    });

    test.each([
      "> a quote\nfollowed by a note",
      "a > b",
      "->not a marker",
      "    > a code block",
    ])("keeps %j, which isn't wholly a blockquote", (content) => {
      expect(normalizeQuoteContent(content)).toEqual({
        text: content,
        removedQuotes: false,
      });
    });

    test("shows a quote card saved with markers without them", () => {
      const card = testDoc("cards", { type: "quote", content: "> a\n> b" });
      expect(applyQuoteDisplayFormatting(card).content).toBe("a\nb");
    });

    test("leaves a text card's blockquote alone", () => {
      const card = testDoc("cards", { type: "text", content: "> a" });
      expect(applyQuoteDisplayFormatting(card)).toBe(card);
    });
  });
});
