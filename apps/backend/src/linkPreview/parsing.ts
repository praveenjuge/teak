import { cutText } from "@teak/shared/text/cutText";
import type {
  FilesScrapeResultItem,
  FilesScrapeSelectorResult,
} from "../protocol";
import {
  AUTHOR_SOURCES,
  CANONICAL_SOURCES,
  DESCRIPTION_SOURCES,
  FAVICON_SOURCES,
  FINAL_URL_SOURCES,
  IMAGE_SOURCES,
  PUBLISHED_TIME_SOURCES,
  PUBLISHER_SOURCES,
  SITE_NAME_SOURCES,
  TITLE_SOURCES,
} from "./selectors";
import {
  type LinkPreviewMetadata,
  type SelectorSource,
  TEAK_SCRAPER_SOURCE,
} from "./types";

export const toSelectorMap = (
  results?: FilesScrapeSelectorResult[]
): Map<string, FilesScrapeResultItem[]> => {
  const map = new Map<string, FilesScrapeResultItem[]>();
  if (!results) {
    return map;
  }
  for (const entry of results) {
    map.set(entry.selector, entry.results);
  }
  return map;
};

export const findAttributeValue = (
  item: FilesScrapeResultItem | undefined,
  attribute: string
): string | undefined => {
  if (!item?.attributes) {
    return undefined;
  }
  const needle = attribute.toLowerCase();
  const match = item.attributes.find(
    (attr) => attr.name.toLowerCase() === needle
  );
  return match?.value?.trim() || undefined;
};

export const getSelectorValue = (
  map: Map<string, FilesScrapeResultItem[]>,
  source: SelectorSource
): string | undefined => {
  const candidates = map.get(source.selector) ?? [];
  const primary =
    candidates.find((item) => {
      if (source.attribute === "text") {
        const value = item.text?.trim() || item.html?.trim();
        return Boolean(value);
      }
      const attrValue = findAttributeValue(item, source.attribute);
      return Boolean(attrValue);
    }) ?? candidates[0];

  if (!primary) {
    return undefined;
  }

  if (source.attribute === "text") {
    return primary.text?.trim() || primary.html?.trim() || undefined;
  }

  return findAttributeValue(primary, source.attribute);
};

export const firstFromSources = (
  map: Map<string, FilesScrapeResultItem[]>,
  sources: SelectorSource[]
): string | undefined => {
  for (const source of sources) {
    const value = getSelectorValue(map, source);
    if (value?.trim()) {
      return value.trim();
    }
  }
  return undefined;
};

const isHighSurrogate = (code: number): boolean =>
  code >= 0xd8_00 && code <= 0xdb_ff;

export const sanitizeText = (
  value: string | undefined,
  maxLength: number
): string | undefined => {
  if (!value) {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return undefined;
  }
  if (normalized.length > maxLength) {
    const cut = cutText(normalized, maxLength);
    return isHighSurrogate(cut.charCodeAt(cut.length - 1))
      ? cut.slice(0, -1)
      : cut;
  }
  return normalized;
};

export const sanitizeUrl = (
  baseUrl: string,
  value: string | undefined,
  { allowData }: { allowData?: boolean } = {}
): string | undefined => {
  if (!value) {
    return undefined;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  if (/^data:/i.test(trimmed)) {
    return allowData ? trimmed : undefined;
  }

  if (/^(javascript:|mailto:)/i.test(trimmed)) {
    return undefined;
  }

  const resolved = URL.parse(trimmed, baseUrl);
  if (!resolved) {
    return undefined;
  }
  if (!/^https?:/i.test(resolved.protocol)) {
    return undefined;
  }
  return resolved.toString();
};

export const sanitizeImageUrl = (
  baseUrl: string,
  value: string | undefined
): string | undefined => {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (/^data:/i.test(trimmed)) {
    return /^data:image\//i.test(trimmed) ? trimmed : undefined;
  }
  return sanitizeUrl(baseUrl, trimmed, { allowData: true });
};

export const buildDebugRaw = (
  results?: FilesScrapeSelectorResult[]
): FilesScrapeSelectorResult[] | undefined => {
  if (!results) {
    return undefined;
  }
  return results.map((entry) => ({
    selector: entry.selector,
    results: entry.results.slice(0, 1).map((item) => ({
      text: item.text,
      attributes: item.attributes,
    })),
  }));
};

export const parseLinkPreview = (
  normalizedUrl: string,
  results?: FilesScrapeSelectorResult[]
) => {
  const selectorMap = toSelectorMap(results);

  const title = sanitizeText(firstFromSources(selectorMap, TITLE_SOURCES), 512);
  const description = sanitizeText(
    firstFromSources(selectorMap, DESCRIPTION_SOURCES),
    2048
  );
  const imageUrl = sanitizeImageUrl(
    normalizedUrl,
    firstFromSources(selectorMap, IMAGE_SOURCES)
  );
  const faviconUrl = sanitizeUrl(
    normalizedUrl,
    firstFromSources(selectorMap, FAVICON_SOURCES)
  );
  const siteName = sanitizeText(
    firstFromSources(selectorMap, SITE_NAME_SOURCES),
    256
  );
  const author = sanitizeText(
    firstFromSources(selectorMap, AUTHOR_SOURCES),
    256
  );
  const publisher = sanitizeText(
    firstFromSources(selectorMap, PUBLISHER_SOURCES),
    256
  );
  const publishedAtRaw = firstFromSources(selectorMap, PUBLISHED_TIME_SOURCES);
  const publishedAt = publishedAtRaw
    ? publishedAtRaw.trim().slice(0, 128)
    : undefined;
  const canonicalUrl = sanitizeUrl(
    normalizedUrl,
    firstFromSources(selectorMap, CANONICAL_SOURCES)
  );
  const finalUrlCandidate = sanitizeUrl(
    normalizedUrl,
    firstFromSources(selectorMap, FINAL_URL_SOURCES)
  );

  return {
    title,
    description,
    imageUrl,
    faviconUrl,
    siteName,
    author,
    publisher,
    publishedAt,
    canonicalUrl,
    finalUrl: finalUrlCandidate ?? canonicalUrl ?? normalizedUrl,
    raw: buildDebugRaw(results),
  };
};

export const buildSuccessPreview = (
  url: string,
  parsed: Omit<LinkPreviewMetadata, "fetchedAt" | "source" | "status" | "url">,
  now: number
): LinkPreviewMetadata => ({
  source: TEAK_SCRAPER_SOURCE,
  status: "success",
  fetchedAt: now,
  url,
  ...parsed,
});

export const buildErrorPreview = (
  url: string,
  error: {
    type: string;
    message?: string;
    details?: unknown;
  },
  now: number,
  extras?: Pick<
    LinkPreviewMetadata,
    "screenshotStorageKey" | "screenshotUpdatedAt"
  >
): LinkPreviewMetadata => ({
  source: TEAK_SCRAPER_SOURCE,
  status: "error",
  fetchedAt: now,
  url,
  finalUrl: url,
  ...(extras?.screenshotStorageKey
    ? {
        screenshotStorageKey: extras.screenshotStorageKey,
        screenshotUpdatedAt: extras.screenshotUpdatedAt,
      }
    : {}),
  error,
});
