import type { PagePattern } from "@teak/shared/service/pagePatterns";
import type { ExtractedPost } from "../../../types/social";
import { findListedPosts } from "./shared";

const HACKER_NEWS_HOST = "news.ycombinator.com";

const isExternalHttpUrl = (href: string): URL | null => {
  // eslint-disable-next-line teak/no-promise-code -- content scripts stay Effect-free; they run on every page.
  try {
    const parsed = new URL(href, window.location.origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.hostname.toLowerCase() === HACKER_NEWS_HOST) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

export const findHackerNewsPosts = (
  pattern: PagePattern,
  root: ParentNode
): HTMLElement[] =>
  window.location.pathname === "/item" ? [] : findListedPosts(pattern, root);

export const extractHackerNewsPost = (
  pattern: PagePattern,
  postElement: HTMLElement
): ExtractedPost | null => {
  const row = postElement.closest("tr");
  const storyId = row?.getAttribute("id");
  if (!(storyId && /^\d+$/u.test(storyId))) {
    return null;
  }

  const titleAnchor = postElement.querySelector<HTMLAnchorElement>(
    pattern.link
  );
  const href = titleAnchor?.getAttribute("href");
  if (!href) {
    return null;
  }

  const parsed = isExternalHttpUrl(href);
  if (!parsed) {
    return null;
  }

  return {
    platform: "hackernews",
    permalink: parsed.toString(),
    postKey: `hackernews:${storyId}`,
  };
};
