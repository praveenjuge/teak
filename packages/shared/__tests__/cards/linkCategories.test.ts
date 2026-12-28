import { describe, expect, it } from "bun:test";
import {
  doneActionLabel,
  isLinkCategory,
  LINK_CATEGORIES,
  LINK_CATEGORY_DEFAULT_CONFIDENCE,
  type LinkDoneVerb,
  MASTODON_HOSTS,
} from "../../cards/linkCategories";

describe("LINK_CATEGORIES", () => {
  it("recognizes stored category values and rejects anything else", () => {
    expect(isLinkCategory("social_post")).toBe(true);
    expect(isLinkCategory("repo")).toBe(true);
    expect(isLinkCategory("Social Post")).toBe(false);
    expect(isLinkCategory("toString")).toBe(false);
  });

  it("should have unique categories", () => {
    const unique = new Set(LINK_CATEGORIES);
    expect(unique.size).toBe(LINK_CATEGORIES.length);
  });
});

describe("MASTODON_HOSTS", () => {
  it("lists bare hostnames", () => {
    expect(MASTODON_HOSTS).toContain("mastodon.social");
    for (const host of MASTODON_HOSTS) {
      expect(new URL(`https://${host}/`).hostname).toBe(host);
    }
  });
});

describe("LINK_CATEGORY_DEFAULT_CONFIDENCE", () => {
  it("should be a number between 0 and 1", () => {
    expect(LINK_CATEGORY_DEFAULT_CONFIDENCE).toBeGreaterThanOrEqual(0);
    expect(LINK_CATEGORY_DEFAULT_CONFIDENCE).toBeLessThanOrEqual(1);
  });
});

describe("done states", () => {
  it.each<[string | null | undefined, LinkDoneVerb]>([
    ["movie", "watched"],
    ["game", "played"],
    ["a-category-from-the-future", "done"],
    [undefined, "done"],
    [null, "done"],
    ["", "done"],
  ])("doneActionLabel(%p) is %p", (category, verb) => {
    expect(doneActionLabel(category)).toBe(verb);
  });

  it("keeps every done label within 16 characters", () => {
    for (const category of LINK_CATEGORIES) {
      expect(`Mark as ${doneActionLabel(category)}`.length).toBeLessThanOrEqual(
        16
      );
    }
  });
});
