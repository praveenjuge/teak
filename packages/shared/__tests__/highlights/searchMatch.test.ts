import { describe, expect, test } from "bun:test";
import {
  findHighlightMatch,
  HIGHLIGHT_EXCERPT_CHARS,
} from "../../highlights/searchMatch";

describe("findHighlightMatch", () => {
  const marked = (match: ReturnType<typeof findHighlightMatch>) =>
    match ? match.text.slice(match.matchStart, match.matchEnd) : null;

  test("matches whole words, the last as a prefix, ignoring case and accents", () => {
    const highlights = [
      { id: "a", quote: "Compounding interest grows", note: null },
      { id: "b", quote: "Café culture in Lisbon" },
    ];
    expect(findHighlightMatch(highlights, "compound")?.highlightId).toBe("a");
    // Only the last word is a prefix; "compound" mid-query must be whole.
    expect(findHighlightMatch(highlights, "compound lisbon")?.highlightId).toBe(
      "b"
    );
    expect(marked(findHighlightMatch(highlights, "CAFE"))).toBe("Café");
    expect(findHighlightMatch(highlights, "rest")).toBeNull();
    expect(findHighlightMatch(highlights, "  ")).toBeNull();
  });

  test("a passage beats an earlier highlight's note", () => {
    const match = findHighlightMatch(
      [
        { id: "a", quote: "First passage", note: "about tomatoes" },
        { id: "b", quote: "Tomatoes ripen late" },
      ],
      "tomatoes"
    );
    expect(match).toMatchObject({ field: "quote", highlightId: "b" });
  });

  test("cuts a long passage around the match at word breaks, offsets kept", () => {
    const words = Array.from({ length: 80 }, (_, index) => `word${index}`);
    words[50] = "needle";
    const match = findHighlightMatch(
      [{ id: "a", quote: words.join("  \n ") }],
      "needle"
    );
    expect(match?.text.startsWith("…word")).toBe(true);
    expect(match?.text.endsWith("…")).toBe(true);
    expect(match?.text.length).toBeLessThanOrEqual(HIGHLIGHT_EXCERPT_CHARS + 2);
    expect(match?.text).not.toContain("  ");
    expect(marked(match)).toBe("needle");
  });

  test("starts a short passage just before a match late in it, so a narrow tile shows the word", () => {
    const quote =
      "Your returns are driven by compounding, which takes time to work.";
    const late = findHighlightMatch([{ id: "a", quote }], "compounding");
    expect(late?.text).toBe(
      "…are driven by compounding, which takes time to work."
    );
    expect(marked(late)).toBe("compounding");
    expect(late?.matchStart).toBeLessThanOrEqual(21);
    // A match near the start keeps the passage whole.
    expect(findHighlightMatch([{ id: "a", quote }], "returns")?.text).toBe(
      quote
    );
  });
});
