import { FILES_ARCHIVE_PAGE_FAILURES } from "./files/pageArchive";

export {
  PAGE_ARCHIVE_ROLE,
  PAGE_SNAPSHOT_MAX_BYTES,
  PAGE_SNAPSHOT_MAX_RAW_BYTES,
  PAGE_SNAPSHOT_ROLE,
} from "./files/pageArchive";

/**
 * What the Worker reports, plus `archive_error` for a run that broke, and
 * the two kinds of `http_error` someone can act on: `page_gone` (404, 410)
 * and `site_refused` (the site turns automated visitors away).
 */
export const PAGE_ARCHIVE_FAILURE_REASONS = [
  ...FILES_ARCHIVE_PAGE_FAILURES,
  "archive_error",
  "page_gone",
  "site_refused",
] as const;

export type PageArchiveFailureReason =
  (typeof PAGE_ARCHIVE_FAILURE_REASONS)[number];

export const toPageArchiveFailureReason = (
  value: string | undefined
): PageArchiveFailureReason =>
  (PAGE_ARCHIVE_FAILURE_REASONS as readonly string[]).includes(value ?? "")
    ? (value as PageArchiveFailureReason)
    : "archive_error";

const GONE_STATUSES = new Set([404, 410]);
/** Login walls, paywalls, bot filters and rate limits that never let up. */
const REFUSED_STATUSES = new Set([401, 402, 403, 429, 451]);

export const pageArchiveFailureFor = (
  reason: string | undefined,
  httpStatus?: number
): PageArchiveFailureReason => {
  if (reason === "http_error" && httpStatus !== undefined) {
    if (GONE_STATUSES.has(httpStatus)) {
      return "page_gone";
    }
    if (REFUSED_STATUSES.has(httpStatus)) {
      return "site_refused";
    }
  }
  return toPageArchiveFailureReason(reason);
};

export type PageArchiveSkip =
  | "already_archived"
  | "frozen"
  | "no_url"
  | "not_link"
  | "trashed";

export interface PageArchiveCandidate {
  hasHighlights?: boolean;
  isDeleted?: boolean;
  pageArchive?: { capturedAt: number };
  pendingPageSnapshotAt?: number;
  pendingPageSnapshotKey?: string;
  type: string;
  url?: string;
}

export const pageArchiveSkipReason = (
  card: PageArchiveCandidate,
  options: { refresh?: boolean } = {}
): PageArchiveSkip | null => {
  if (card.type !== "link") {
    return "not_link";
  }
  if (!card.url) {
    return "no_url";
  }
  if (card.isDeleted) {
    return "trashed";
  }
  const archive = card.pageArchive;
  if (archive && card.hasHighlights) {
    return "frozen";
  }
  if (!archive || options.refresh === true) {
    return null;
  }
  const freshSnapshot =
    card.pendingPageSnapshotKey !== undefined &&
    (card.pendingPageSnapshotAt ?? 0) > archive.capturedAt;
  return freshSnapshot ? null : "already_archived";
};
