import { describe, expect, test } from "bun:test";
import {
  MAX_COLOR_FN_ARG_CHARS,
  textCardRulesType,
} from "./classificationRules";

describe("textCardRulesType", () => {
  const functionalColors = (padding: number) => {
    const pad = " ".repeat(padding);
    return `rgb(${pad}1, 2, 3); hsl(${pad}10, 50%, 50%)`;
  };

  test("stops reading rgb() and hsl() arguments past the bound", () => {
    expect(
      textCardRulesType({ content: functionalColors(MAX_COLOR_FN_ARG_CHARS) })
    ).toBe("text");
  });

  test("an unclosed rgb( followed by a long note stays text", () => {
    expect(textCardRulesType({ content: `rgb(${"1, ".repeat(100_000)}` })).toBe(
      "text"
    );
  });
});
