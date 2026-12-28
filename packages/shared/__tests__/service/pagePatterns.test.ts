import { describe, expect, test } from "bun:test";
import {
  PAGE_PATTERN_PLATFORMS,
  PAGE_PATTERNS,
  postIdFromPath,
  readPagePatterns,
} from "../../service/pagePatterns";

describe("postIdFromPath", () => {
  test.each([
    ["/teak/status/123", "x", "123"],
    ["/teak/status/123/photo/1", "x", "123"],
    ["/teak/STATUS/123", "x", "123"],
    ["/i/web/status/123", "x", null],
    ["/teak/status/abc", "x", null],
    ["/teak/status", "x", null],
    ["/p/DBY4_a-b/", "instagram", "DBY4_a-b"],
    ["/reel/C1/", "instagram", "C1"],
    ["/teak/p/C1/", "instagram", null],
    ["/pin/99/", "pinterest", "99"],
    ["/pin/", "pinterest", null],
  ] as const)("%s on %s is %p", (path, platform, id) => {
    expect(postIdFromPath(path, PAGE_PATTERNS[platform].paths ?? [])).toBe(id);
  });
});

describe("readPagePatterns", () => {
  test("reads back what the backend serves", () => {
    expect(readPagePatterns(JSON.parse(JSON.stringify(PAGE_PATTERNS)))).toEqual(
      PAGE_PATTERNS
    );
  });

  test("takes a site's changed selectors and leaves the others alone", () => {
    const x = { ...PAGE_PATTERNS.x, posts: ["article.post"] };
    expect(readPagePatterns({ x })).toEqual({ ...PAGE_PATTERNS, x });
  });

  test.each([
    ["nothing", undefined],
    ["a list", []],
    ["a site that isn't an object", { x: "article" }],
    ["no posts", { x: { ...PAGE_PATTERNS.x, posts: [] } }],
    ["an empty selector", { x: { ...PAGE_PATTERNS.x, link: " " } }],
    ["a path without an id", { x: { ...PAGE_PATTERNS.x, paths: ["/home"] } }],
    [
      "a pattern in a path",
      { x: { ...PAGE_PATTERNS.x, paths: ["/(a+)+/:id"] } },
    ],
    [
      "a position that isn't an offset",
      {
        x: {
          ...PAGE_PATTERNS.x,
          position: { top: "url(x)", right: "0px", bottom: "0px", left: "0px" },
        },
      },
    ],
    [
      "a missing place for the button",
      { sidebar: { ...PAGE_PATTERNS.sidebar, mount: undefined } },
    ],
  ])("uses the built-in patterns for %s", (_label, served) => {
    expect(readPagePatterns(served)).toEqual(PAGE_PATTERNS);
  });

  test("ignores a site the extension doesn't know", () => {
    const served = { ...PAGE_PATTERNS, elsewhere: PAGE_PATTERNS.x };
    expect(Object.keys(readPagePatterns(served)).sort()).toEqual(
      [...PAGE_PATTERN_PLATFORMS].sort()
    );
  });

  test("uses the built-in pattern when the browser can't run the served one", () => {
    const x = { ...PAGE_PATTERNS.x, link: "a[" };
    expect(readPagePatterns({ x }, ({ link }) => link !== "a[").x).toEqual(
      PAGE_PATTERNS.x
    );
  });
});
