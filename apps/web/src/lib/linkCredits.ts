import { US_ENGLISH_LOCALE } from "./englishTranslators";

interface LinkCreditsSource {
  author?: string | null;
  hostname?: string | null;
  publishedAt?: string | null;
  publisher?: string | null;
}

const MAX_NAME_LENGTH = 80;

const looksLikeUrl = (value: string) =>
  /^(?:https?:)?\/\//iu.test(value) || /^www\./iu.test(value);

const cleanName = (value?: string | null): string | null => {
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
function formatPublishedDate(
  publishedAt?: string | null,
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

/** Who a link's page is by and when it came out, each once. */
export function linkCredits(
  source: LinkCreditsSource,
  locale: string | undefined = US_ENGLISH_LOCALE
) {
  const author = cleanName(source.author);
  const publisher = cleanName(source.publisher);
  const key = publisher && comparable(publisher);
  const repeats =
    !key ||
    namesHost(key, source.hostname) ||
    (author !== null && key === comparable(author));
  return {
    author,
    published: formatPublishedDate(source.publishedAt, locale),
    publisher: repeats ? null : publisher,
  };
}
