/** In this file, not storage.ts, which imports `effect`, so fileKinds.ts stays plain. */
export const FILES_UPLOAD_MAX_BYTES = 100 * 1024 * 1024;

export const FILES_EXTRACTED_TEXT_MAX_CHARACTERS = 512 * 1024;
export const FILES_PDF_TEXT_MAX_PAGES = 500;

export const FILES_IMPORT_MODES = [
  "bookmarks",
  "pocket",
  "raindrop",
  "instapaper",
  "readwise",
  "omnivore",
  "linkwarden",
  "mymind",
  "csv",
  "links",
  "archive",
] as const;
export type FilesImportMode = (typeof FILES_IMPORT_MODES)[number];
export const MAX_IMPORT_CARDS = 10_000;
export const MAX_IMPORT_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_IMPORT_ARCHIVE_BYTES = 5 * 1024 ** 3;
