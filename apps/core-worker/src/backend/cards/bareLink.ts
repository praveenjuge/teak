import { extractUrlFromContent } from "@teak/shared/utils/linkDetection";
import { urlKey } from "@teak/shared/utils/urlKey";

export const isBareLinkContent = (content: string, url: string): boolean => {
  const trimmed = content.trim();
  if (!trimmed || trimmed === url) {
    return true;
  }
  const extracted = extractUrlFromContent(trimmed);
  if (!extracted.url || extracted.cleanedContent !== extracted.url) {
    return false;
  }
  return (
    extracted.url === url ||
    (urlKey(extracted.url) ?? extracted.url) === (urlKey(url) ?? url)
  );
};
