/**
 * Where the extension finds posts on the sites it adds a save button to: CSS
 * selectors, path shapes and button positions, as plain data. The backend
 * serves these (`clientLists.ts`), so a site that changes its page is fixed
 * with a deploy, and the extension falls back to this copy. What to do with a
 * match, and which sites get buttons at all, stays in the extension's code:
 * the browser stores allow remote data, not remote logic.
 *
 * Content scripts run on every page, so this file imports nothing.
 */
export const PAGE_PATTERN_PLATFORMS = [
  "x",
  "instagram",
  "pinterest",
  "hackernews",
  "sidebar",
  "heydesigner",
] as const;

export type PagePatternPlatform = (typeof PAGE_PATTERN_PLATFORMS)[number];

export interface ButtonPosition {
  readonly bottom: string;
  readonly left: string;
  readonly right: string;
  readonly top: string;
}

export interface PagePattern {
  /** Finds the links in a post; the first that leads to the post wins. */
  readonly link: string;
  /** The part of a post the button goes in; the post itself without one. */
  readonly mount?: string;
  /**
   * The paths a post's own page has: `*` is any one segment, `:number` and
   * `:id` the post's id, anything else that word. More may follow.
   */
  readonly paths?: readonly string[];
  /** Where the button floats over a post, for the sites where it does. */
  readonly position?: ButtonPosition;
  /** Finds the posts on a page. With several, a post is taken once. */
  readonly posts: readonly string[];
}

export type PagePatterns = Readonly<Record<PagePatternPlatform, PagePattern>>;

export const PAGE_PATTERNS: PagePatterns = {
  x: {
    posts: ['article[data-testid="tweet"]'],
    link: 'a[href*="/status/"]',
    paths: ["/*/status/:number"],
    position: { top: "auto", right: "auto", bottom: "8px", left: "8px" },
  },
  instagram: {
    posts: ["article"],
    link: 'a[href*="/p/"], a[href*="/reel/"]',
    paths: ["/p/:id", "/reel/:id"],
    position: { top: "54px", right: "8px", bottom: "auto", left: "auto" },
  },
  pinterest: {
    posts: [
      '[data-test-id="pin"]',
      '[data-test-id="pinWrapper"]',
      '[data-grid-item="true"]',
    ],
    link: 'a[href*="/pin/"]',
    paths: ["/pin/:number"],
    position: { top: "64px", right: "12px", bottom: "auto", left: "auto" },
  },
  hackernews: {
    posts: ["tr.athing > td.title:last-child"],
    link: ".titleline > a",
    mount: ".titleline",
  },
  sidebar: {
    posts: [".post-content"],
    link: 'a.post-link[href*="/out?url="]',
    mount: ".post-title",
  },
  heydesigner: {
    posts: ["main article > section > ul > li"],
    link: ':scope > a[href^="http"]',
  },
};

const ID_SHAPES: Record<string, RegExp> = {
  ":id": /^[A-Za-z0-9_-]+/u,
  ":number": /^\d+/u,
};

/** The post's id in a path that has one of these shapes. */
export const postIdFromPath = (
  pathname: string,
  shapes: readonly string[]
): string | null => {
  const segments = pathname.split("/").slice(1);
  for (const shape of shapes) {
    let id: string | null = null;
    const fits = shape
      .split("/")
      .slice(1)
      .every((part, index) => {
        const segment = segments[index];
        if (!segment) {
          return false;
        }
        const idShape = ID_SHAPES[part];
        if (idShape) {
          id = segment.match(idShape)?.[0] ?? null;
          return id !== null;
        }
        return part === "*" || part.toLowerCase() === segment.toLowerCase();
      });
    if (fits && id !== null) {
      return id;
    }
  }
  return null;
};

const MAX_LENGTH = 300;
const MAX_ENTRIES = 10;
const OFFSET = /^(?:auto|\d{1,3}px)$/u;
const PATH_SHAPE = /^(?:\/(?:\*|:id|:number|[\w-]+))+$/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= MAX_LENGTH;

const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= MAX_ENTRIES &&
  value.every(isText);

const isPosition = (value: unknown): value is ButtonPosition =>
  isRecord(value) &&
  ["top", "right", "bottom", "left"].every((side) => {
    const offset = value[side];
    return typeof offset === "string" && OFFSET.test(offset);
  });

/** A served pattern that says everything the built-in one does, or null. */
const readPattern = (
  value: unknown,
  builtIn: PagePattern
): PagePattern | null => {
  if (!isRecord(value)) {
    return null;
  }
  const { link, mount, paths, position, posts } = value;
  if (!(isText(link) && isTextList(posts))) {
    return null;
  }
  const pathsFit = builtIn.paths
    ? isTextList(paths) &&
      paths.every(
        (path) => PATH_SHAPE.test(path) && /:(?:id|number)/u.test(path)
      )
    : paths === undefined;
  const positionFits = builtIn.position
    ? isPosition(position)
    : position === undefined;
  const mountFits = mount === undefined ? !builtIn.mount : isText(mount);
  if (!(pathsFit && positionFits && mountFits)) {
    return null;
  }
  return {
    link,
    posts,
    ...(mount === undefined ? {} : { mount: mount as string }),
    ...(paths === undefined ? {} : { paths: paths as string[] }),
    ...(position === undefined ? {} : { position: position as ButtonPosition }),
  };
};

/**
 * The patterns to use, from what the backend served: each site's own when it
 * reads and `usable` takes its selectors, the built-in one otherwise.
 */
export const readPagePatterns = (
  served: unknown,
  usable: (pattern: PagePattern) => boolean = () => true
): PagePatterns => {
  const given = isRecord(served) ? served : {};
  return Object.fromEntries(
    PAGE_PATTERN_PLATFORMS.map((platform) => {
      const builtIn = PAGE_PATTERNS[platform];
      const pattern = readPattern(given[platform], builtIn);
      return [platform, pattern && usable(pattern) ? pattern : builtIn];
    })
  ) as unknown as PagePatterns;
};
