import type { TeakSaveResponse } from "../types/messages";

/**
 * What the popup says for each failure, by its code. A failure the extension
 * finds itself has to be here (`errorResponse`), so none shows in English to
 * someone who reads another language.
 */
export const FAILURE_WORDS = {
  ASSET_DOWNLOAD_FAILED: "downloadFailed",
  ASSET_IS_PAGE: "downloadFailed",
  ASSET_REDIRECTED: "downloadFailed",
  EMPTY_CONTENT: "cantSavePageDetail",
  FILE_TOO_LARGE: "fileTooLarge",
  NETWORK_ERROR: "unreachable",
  RATE_LIMITED: "rateLimited",
  TIMEOUT: "unreachable",
  UNSAFE_ASSET_URL: "unsafeAddress",
  UNSUPPORTED_HOST: "cantSavePageDetail",
  UNSUPPORTED_TYPE: "unsupportedFile",
} as const;

export type FailureCode = keyof typeof FAILURE_WORDS;

/** `message` is for logs: the popup says the code's words. */
export const errorResponse = (
  message: string,
  code: FailureCode
): TeakSaveResponse => ({ code, message, status: "error" });
