import {
  FileFormatValidationError,
  fileUploadErrorCode,
  validateUploadFile,
} from "@teak/shared/files/fileFormats";
import {
  isMarkdownFileName,
  MarkdownContentError,
  validateMarkdownByteLength,
} from "@teak/shared/text/markdown";
import type { ReadError } from "../reads/appApi";
import { checked, refuse } from "../writes/context";

/** What a shared file check threw, as the refusal the apps show. */
export const fileRefusal = (error: unknown): ReadError | null => {
  if (error instanceof FileFormatValidationError) {
    return refuse(fileUploadErrorCode(error), error.message);
  }
  if (error instanceof MarkdownContentError) {
    return refuse(error.code, error.message);
  }
  return null;
};

export const validateUploadRequest = (args: {
  fileName: string;
  fileSize: number;
  mimeType: string;
}) =>
  checked(() => {
    const validated = validateUploadFile(args);
    if (isMarkdownFileName(validated.fileName)) {
      validateMarkdownByteLength(args.fileSize);
    }
    return validated;
  }, fileRefusal);
