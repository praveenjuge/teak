import {
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import type { Doc } from "../../../backend/documents/model";
import type { ReadEnv } from "../../../backend/reads/context";

// What an import needs beyond @teak/shared: its constants, the key builders
// and `importedBookmarkTitle`. The keys must match the ones the Core Worker
// builds.

type ImportJobDoc = Doc<"importJobs">;

/** `IMPORT_PART_BYTES`: the size of each multipart part but the last. */
export const IMPORT_PART_BYTES = 64 * 1024 * 1024;
export const IMPORT_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

export const ACTIVE_IMPORT_STATUSES = [
  "uploading",
  "queued",
  "parsing",
  "importing",
] as const;

export const isActiveImport = (status: string): boolean =>
  (ACTIVE_IMPORT_STATUSES as readonly string[]).includes(status);

export const importUserKeyPrefix = (
  env: Pick<ReadEnv, "R2_KEY_PREFIX">,
  userId: string
): string => filesCardKeyPrefix(parseFilesKeyPrefix(env.R2_KEY_PREFIX), userId);

export const importStagedPartKey = (
  userKeyPrefix: string,
  jobId: string,
  part: number
) => `${userKeyPrefix}/imports/${jobId}/staged/${part}.json`;

export const importStagedPartKeys = (
  userKeyPrefix: string,
  jobId: string,
  stagedItems?: { parts: number }
): string[] =>
  Array.from({ length: stagedItems?.parts ?? 0 }, (_, index) =>
    importStagedPartKey(userKeyPrefix, jobId, index + 1)
  );

export const importedBookmarkTitle = (
  mode: ImportJobDoc["mode"],
  item: { content: string; metadataTitle?: string; type: string; url?: string }
): string | undefined => {
  if (mode === "archive") {
    return item.metadataTitle;
  }
  if (item.type !== "link" || !item.url) {
    return;
  }
  const title = item.content.trim();
  return title && title !== item.url ? title : undefined;
};
