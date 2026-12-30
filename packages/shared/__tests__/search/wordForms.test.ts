import { describe, expect, it } from "bun:test";
import { holdsSearchWords, singularForms } from "../../search/wordForms";

describe("singular forms of a search word", () => {
  it.each([
    ["bananas", "banana"],
    ["movies", "movie"],
    ["stories", "story"],
    ["boxes", "box"],
    ["buses", "bus"],
    ["uses", "use"],
    ["courses", "course"],
    ["glasses", "glass"],
    ["analyses", "analysis"],
    ["theses", "thesis"],
    ["t-shirts", "t-shirt"],
    ["recetas", "receta"],
  ])("%s finds %s", (plural, singular) => {
    expect(singularForms(plural)).toContain(singular);
    expect(holdsSearchWords(`one ${singular}, please`, [plural])).toBe(true);
  });

  it.each([
    "canvas",
    "e-canvas",
    "news",
    "https",
    "glass",
    "bus",
    "analysis",
    "ios",
    "banana",
  ])("%s has none", (word) => {
    expect(singularForms(word)).toEqual([]);
  });

  it("doesn't read a plural as another word, or as part of one", () => {
    expect(holdsSearchWords("read these first", ["theses"])).toBe(false);
    expect(holdsSearchWords("contact us", ["uses"])).toBe(false);
    expect(holdsSearchWords("education category", ["cats"])).toBe(false);
    expect(holdsSearchWords("a cat", ["cats", "dogs"])).toBe(false);
  });
});
