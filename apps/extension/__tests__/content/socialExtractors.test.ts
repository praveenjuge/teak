import { afterEach, describe, expect, test } from "bun:test";
import { PAGE_PATTERNS } from "@teak/shared/service/pagePatterns";
import { extractHackerNewsPost } from "../../entrypoints/content/platforms/hackernews";
import { extractHeyDesignerPost } from "../../entrypoints/content/platforms/heydesigner";
import { extractOwnPost } from "../../entrypoints/content/platforms/ownPosts";
import { extractSidebarPost } from "../../entrypoints/content/platforms/sidebar";

const previousWindow = (globalThis as { window?: unknown }).window;

const setWindowOrigin = (origin: string, pathname = "/") => {
  (globalThis as { window?: unknown }).window = {
    location: { origin, pathname },
  };
};

const createAnchor = (href: string) =>
  ({
    getAttribute: (name: string) => (name === "href" ? href : null),
  }) as unknown as HTMLAnchorElement;

const createPost = (anchors: HTMLAnchorElement[]) =>
  ({
    querySelectorAll: () => anchors,
  }) as unknown as HTMLElement;

const createQuerySelectorPost = (anchor: HTMLAnchorElement | null) =>
  ({
    querySelector: () => anchor,
  }) as unknown as HTMLElement;

const createHackerNewsCell = ({
  href,
  storyId,
}: {
  href: string | null;
  storyId: string | null;
}) =>
  ({
    // Only the row's tag: its class is the served pattern's to know.
    closest: (selector: string) =>
      storyId === null || selector !== "tr"
        ? null
        : ({
            getAttribute: (name: string) => (name === "id" ? storyId : null),
          } as unknown as HTMLElement),
    querySelector: () =>
      href === null
        ? null
        : ({
            getAttribute: (name: string) => (name === "href" ? href : null),
          } as unknown as HTMLAnchorElement),
  }) as unknown as HTMLElement;

afterEach(() => {
  (globalThis as { window?: unknown }).window = previousWindow;
});

describe("social platform extractors", () => {
  test("extracts X post permalink and key", () => {
    setWindowOrigin("https://x.com");

    const post = createPost([createAnchor("/teak/status/123456789")]);
    const extracted = extractOwnPost("x", PAGE_PATTERNS.x, post);

    expect(extracted).toEqual({
      platform: "x",
      permalink: "https://x.com/teak/status/123456789",
      postKey: "x:123456789",
    });
  });

  test("extracts Instagram post permalink and key", () => {
    setWindowOrigin("https://www.instagram.com");

    const post = createPost([createAnchor("/p/DBY4WfSxA0a/")]);
    const extracted = extractOwnPost(
      "instagram",
      PAGE_PATTERNS.instagram,
      post
    );

    expect(extracted).toEqual({
      platform: "instagram",
      permalink: "https://www.instagram.com/p/DBY4WfSxA0a/",
      postKey: "instagram:DBY4WfSxA0a",
    });
  });

  test("extracts Pinterest pin permalink and key", () => {
    setWindowOrigin("https://www.pinterest.com");

    const post = createPost([createAnchor("/pin/123456789012345/")]);
    const extracted = extractOwnPost(
      "pinterest",
      PAGE_PATTERNS.pinterest,
      post
    );

    expect(extracted).toEqual({
      platform: "pinterest",
      permalink: "https://www.pinterest.com/pin/123456789012345/",
      postKey: "pinterest:123456789012345",
    });
  });

  test("reads a post's address in a shape the backend added", () => {
    setWindowOrigin("https://www.instagram.com");

    const post = createPost([createAnchor("/teak/p/DBY4WfSxA0a/")]);
    const served = {
      ...PAGE_PATTERNS.instagram,
      paths: [...(PAGE_PATTERNS.instagram.paths ?? []), "/*/p/:id"],
    };

    expect(
      extractOwnPost("instagram", PAGE_PATTERNS.instagram, post)
    ).toBeNull();
    expect(extractOwnPost("instagram", served, post)?.postKey).toBe(
      "instagram:DBY4WfSxA0a"
    );
  });

  test("never takes a link to another site as a post", () => {
    setWindowOrigin("https://x.com");

    const post = createPost([
      createAnchor("https://x.com.example.com/teak/status/1"),
    ]);

    expect(extractOwnPost("x", PAGE_PATTERNS.x, post)).toBeNull();
  });

  test("extracts Hacker News story permalink and key", () => {
    setWindowOrigin("https://news.ycombinator.com");

    const post = createHackerNewsCell({
      href: "https://example.com/story",
      storyId: "47295537",
    });
    const extracted = extractHackerNewsPost(PAGE_PATTERNS.hackernews, post);

    expect(extracted).toEqual({
      platform: "hackernews",
      permalink: "https://example.com/story",
      postKey: "hackernews:47295537",
    });
  });

  test("skips Hacker News self-post rows", () => {
    setWindowOrigin("https://news.ycombinator.com");

    const post = createHackerNewsCell({
      href: "item?id=47295537",
      storyId: "47295537",
    });

    expect(extractHackerNewsPost(PAGE_PATTERNS.hackernews, post)).toBeNull();
  });

  test("extracts Sidebar post permalink and key from the outbound wrapper", () => {
    setWindowOrigin("https://sidebar.io");

    const post = createPost([
      createAnchor(
        "https://sidebar.io/out?url=https%3A%2F%2Fexample.com%2Fstory%2F%3Fref%3Dsidebar#top"
      ),
    ]);
    const extracted = extractSidebarPost(PAGE_PATTERNS.sidebar, post);

    expect(extracted).toEqual({
      platform: "sidebar",
      permalink: "https://example.com/story",
      postKey: "sidebar:https://example.com/story",
    });
  });

  test("skips Sidebar rows without a valid outbound article URL", () => {
    setWindowOrigin("https://sidebar.io");

    const post = createPost([
      createAnchor("https://sidebar.io/out?url=mailto:test@example.com"),
    ]);

    expect(extractSidebarPost(PAGE_PATTERNS.sidebar, post)).toBeNull();
  });

  test("extracts HeyDesigner post permalink and key", () => {
    setWindowOrigin("https://heydesigner.com");

    const post = createQuerySelectorPost(
      createAnchor(
        "https://example.com/story/?utm_source=heydesigner.com&utm_campaign=daily#section"
      )
    );
    const extracted = extractHeyDesignerPost(PAGE_PATTERNS.heydesigner, post);

    expect(extracted).toEqual({
      platform: "heydesigner",
      permalink: "https://example.com/story",
      postKey: "heydesigner:https://example.com/story",
    });
  });

  test("skips HeyDesigner rows without a valid outbound article URL", () => {
    setWindowOrigin("https://heydesigner.com");

    const post = createQuerySelectorPost(null);

    expect(extractHeyDesignerPost(PAGE_PATTERNS.heydesigner, post)).toBeNull();
  });

  test("skips Hacker News rows without a story id", () => {
    setWindowOrigin("https://news.ycombinator.com");

    const post = createHackerNewsCell({
      href: "https://example.com/story",
      storyId: null,
    });

    expect(extractHackerNewsPost(PAGE_PATTERNS.hackernews, post)).toBeNull();
  });
});
