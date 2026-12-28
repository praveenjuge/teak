import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import {
  buildSearchVocabulary,
  respell as respelled,
  typoDistance,
} from "./spelling";

const respell = (...args: Parameters<typeof respelled>) =>
  Option.getOrNull(respelled(...args));

const vocabulary = buildSearchVocabulary([
  "kestrel",
  "Kestrel nesting boxes",
  "design systems",
  "verify-navx",
  "heron",
  "art",
]);

describe("respell", () => {
  test("corrects a typo to a word from the person's own cards", () => {
    expect(respell("kestral", ["kestral"], vocabulary)).toBe("kestrel");
    expect(respell("desing", ["desing"], vocabulary)).toBe("design");
  });

  test("keeps the rest of the search as typed", () => {
    expect(respell("kestral  tag:Art -heron", ["kestral"], vocabulary)).toBe(
      "kestrel  tag:Art -heron"
    );
  });

  test("offers nothing for a word far from every known one", () => {
    expect(respell("zebra", ["zebra"], vocabulary)).toBeNull();
    expect(respell("kestral", ["kestral"], new Map())).toBeNull();
  });

  test("short words allow one typo, longer ones two", () => {
    expect(respell("hron", ["hron"], vocabulary)).toBe("heron");
    expect(respell("hrnx", ["hrnx"], vocabulary)).toBeNull();
    expect(respell("heorn", ["heorn"], vocabulary)).toBe("heron");
    expect(respell("verfy-nvax", ["verfy-nvax"], vocabulary)).toBe(
      "verify-navx"
    );
  });

  test("prefers the word the person uses most", () => {
    const counted = buildSearchVocabulary(["cart", "card card card"]);
    expect(respell("carx", ["carx"], counted)).toBe("card");
  });
});

describe("typoDistance", () => {
  test("counts a swap of neighbours as one edit", () => {
    expect(typoDistance("kestral", "kestrel", 2)).toBe(1);
    expect(typoDistance("ab", "ba", 2)).toBe(1);
    expect(typoDistance("abc", "xyz", 1)).toBe(2);
  });
});
