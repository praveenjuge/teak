import type { TeakTranslator } from "@teak/i18n";
import { US_ENGLISH_LOCALE } from "./englishTranslators";

export interface LinkBylineSource {
  author?: string;
  hostname?: string | null;
  publishedAt?: string;
  publisher?: string;
}

const MAX_NAME_LENGTH = 80;

const looksLikeUrl = (value: string) =>
  /^(?:https?:)?\/\//iu.test(value) || /^www\./iu.test(value);

const cleanName = (value?: string): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const name = value
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^by\s+/iu, "")
    .trim();
  if (!name || looksLikeUrl(name)) {
    return null;
  }
  if (name.length <= MAX_NAME_LENGTH) {
    return name;
  }
  return `${name.slice(0, MAX_NAME_LENGTH - 1).trimEnd()}…`;
};

const comparable = (value: string) =>
  value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

const namesHost = (key: string, hostname?: string | null) =>
  Boolean(hostname) &&
  (hostname as string)
    .toLowerCase()
    .split(".")
    .some((label) => label !== "www" && comparable(label) === key);

/**
 * The `/v1` card's `linkPublishedAt` (an ISO time the server already checked)
 * as a date. Pages give date-only values, so it's formatted in UTC.
 */
export function formatPublishedDate(
  publishedAt?: string,
  locale: string | undefined = US_ENGLISH_LOCALE
): string | null {
  const timestamp = publishedAt ? Date.parse(publishedAt) : Number.NaN;
  if (!Number.isFinite(timestamp)) {
    return null;
  }
  return new Date(timestamp).toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    year: "numeric",
  });
}

export type LinkBylineTranslator = TeakTranslator<"lib.linkByline">;

export function formatLinkByline(
  source: LinkBylineSource,
  t: LinkBylineTranslator,
  locale: string | undefined = US_ENGLISH_LOCALE
): string | null {
  const author = cleanName(source.author);
  let publisher = cleanName(source.publisher);
  if (publisher) {
    const key = comparable(publisher);
    if (
      !key ||
      namesHost(key, source.hostname) ||
      (author !== null && key === comparable(author))
    ) {
      publisher = null;
    }
  }
  const parts = [
    author ? t("byAuthor", { author }) : null,
    publisher,
    formatPublishedDate(source.publishedAt, locale),
  ].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(" · ") : null;
}
