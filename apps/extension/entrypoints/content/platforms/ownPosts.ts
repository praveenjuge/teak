import {
  type PagePattern,
  postIdFromPath,
} from "@teak/shared/service/pagePatterns";
import {
  type ExtractedPost,
  isPlatformInlineSaveHost,
  type Platform,
} from "../../../types/social";

// X, Instagram and Pinterest: a post links to its own page on the same site.

const parsePermalink = (
  platform: Platform,
  pattern: PagePattern,
  href: string
): ExtractedPost | null => {
  // eslint-disable-next-line teak/no-promise-code -- content scripts stay Effect-free; they run on every page.
  try {
    const parsed = new URL(href, window.location.origin);
    const id = isPlatformInlineSaveHost(platform, parsed.hostname)
      ? postIdFromPath(parsed.pathname, pattern.paths ?? [])
      : null;
    return id
      ? {
          platform,
          permalink: parsed.toString(),
          postKey: `${platform}:${id}`,
        }
      : null;
  } catch {
    return null;
  }
};

export const extractOwnPost = (
  platform: Platform,
  pattern: PagePattern,
  postElement: HTMLElement
): ExtractedPost | null => {
  for (const anchor of postElement.querySelectorAll<HTMLAnchorElement>(
    pattern.link
  )) {
    const href = anchor.getAttribute("href");
    const post = href ? parsePermalink(platform, pattern, href) : null;
    if (post) {
      return post;
    }
  }
  return null;
};

/**
 * With several selectors a post can match at more than one depth, as a pin
 * inside its wrapper does, so each post is taken once.
 */
export const findOwnPosts = (
  platform: Platform,
  pattern: PagePattern,
  root: ParentNode
): HTMLElement[] => {
  const [only, ...others] = pattern.posts;
  if (only && others.length === 0) {
    return Array.from(root.querySelectorAll<HTMLElement>(only));
  }
  const posts: HTMLElement[] = [];
  const seen = new Set<string>();
  for (const selector of pattern.posts) {
    for (const candidate of root.querySelectorAll<HTMLElement>(selector)) {
      const key = extractOwnPost(platform, pattern, candidate)?.postKey;
      if (key && !seen.has(key)) {
        seen.add(key);
        posts.push(candidate);
      }
    }
  }
  return posts;
};
