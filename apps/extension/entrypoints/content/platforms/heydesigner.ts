import type { PagePattern } from "@teak/shared/service/pagePatterns";
import type { ExtractedPost } from "../../../types/social";
import { canonicalizeOutboundUrl } from "./shared";

export const extractHeyDesignerPost = (
  pattern: PagePattern,
  postElement: HTMLElement
): ExtractedPost | null => {
  const permalinkAnchor = postElement.querySelector<HTMLAnchorElement>(
    pattern.link
  );
  const href = permalinkAnchor?.getAttribute("href");
  if (!href) {
    return null;
  }

  const permalink = canonicalizeOutboundUrl(href, {
    baseUrl: window.location.origin,
  });
  if (!permalink) {
    return null;
  }

  return {
    platform: "heydesigner",
    permalink,
    postKey: `heydesigner:${permalink}`,
  };
};
