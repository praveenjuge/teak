import type { PagePattern } from "@teak/shared/service/pagePatterns";
import type { ExtractedPost } from "../../../types/social";
import { canonicalizeOutboundUrl } from "./shared";

export const extractSidebarPost = (
  pattern: PagePattern,
  postElement: HTMLElement
): ExtractedPost | null => {
  const permalinkAnchors = postElement.querySelectorAll<HTMLAnchorElement>(
    pattern.link
  );

  for (const anchor of permalinkAnchors) {
    const href = anchor.getAttribute("href");
    if (!href) {
      continue;
    }

    const permalink = canonicalizeOutboundUrl(href, {
      baseUrl: window.location.origin,
      extraSearchParamsToStrip: ["ref"],
      redirectParam: "url",
    });
    if (!permalink) {
      continue;
    }

    return {
      platform: "sidebar",
      permalink,
      postKey: `sidebar:${permalink}`,
    };
  }

  return null;
};
