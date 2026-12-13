const MIB = 1024 * 1024;

export const PAGE_ARCHIVE_ROLE = "page-archive";
export const PAGE_SNAPSHOT_ROLE = "page-snapshot";
export const PAGE_SNAPSHOT_MAX_BYTES = 20 * MIB;
export const PAGE_SNAPSHOT_MAX_RAW_BYTES = 60 * MIB;
/**
 * The largest saved copy a screenshot is taken from: a copy within the
 * snapshot budget plus room for its markup, well under the 32 MiB a message
 * to Browser Run may carry.
 */
export const PAGE_ARCHIVE_SCREENSHOT_MAX_BYTES =
  PAGE_SNAPSHOT_MAX_BYTES + 4 * MIB;

export const FILES_ARCHIVE_PAGE_FAILURES = [
  "blocked_url",
  "too_large",
  "http_error",
  "not_html",
  "unreachable",
] as const;
export type FilesArchivePageFailure =
  (typeof FILES_ARCHIVE_PAGE_FAILURES)[number];

export interface FilesArchivePageParams {
  capturedAt: number;
  destinationKey: string;
  /** Fetch the page again instead of using the 24-hour copy. */
  fresh?: true;
  /**
   * A late retry: inline far fewer assets, so a page whose full copy ran
   * out of time or CPU doesn't cost the same again on every try.
   */
  lean?: true;
  /**
   * The browser extension's gzipped page, a pending upload in the same
   * account. A missing or oversized one falls back to fetching the page.
   */
  snapshotKey?: string;
  url: string;
}

export type FilesArchivePageResult =
  | {
      bytes: number;
      kind: "full" | "text_only";
      pageUrl: string;
      source: "extension" | "server";
      storageKey: string;
      stored: true;
    }
  | { reason: FilesArchivePageFailure; status?: number; stored: false };
