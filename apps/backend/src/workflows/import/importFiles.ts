import { inferFileFormat } from "@teak/shared/files/fileFormats";

const ACTIVE_IMPORT_FORMATS = new Set(["html", "svg"]);

export const importStoredContentType = (item: {
  fileName?: string | null;
  mimeType?: string | null;
}): string => {
  const format = inferFileFormat({
    fileName: item.fileName ?? "file",
    mimeType: item.mimeType,
  });
  if (!format) {
    return "application/octet-stream";
  }
  return ACTIVE_IMPORT_FORMATS.has(format.id)
    ? "text/plain; charset=utf-8"
    : format.mimeType;
};

export const importFileKey = (
  userKeyPrefix: string,
  jobId: string,
  itemId: string,
  fileName: string
): string => {
  const safe =
    fileName.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 100) || "file";
  return `${userKeyPrefix}/import-${jobId}/${itemId}/file/${safe}`;
};

export const importReportKey = (userKeyPrefix: string, jobId: string) =>
  `${userKeyPrefix}/imports/${jobId}/error-report.txt`;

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
