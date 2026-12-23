import { Data, Result } from "effect";
import {
  MARKDOWN_CONTENT_TOO_LARGE_MESSAGE,
  MARKDOWN_INVALID_UTF8_MESSAGE,
} from "./markdownMessages";

export {
  MARKDOWN_CONTENT_TOO_LARGE_MESSAGE,
  MARKDOWN_INVALID_UTF8_MESSAGE,
} from "./markdownMessages";

export const MARKDOWN_CONTENT_MAX_BYTES = 512 * 1024;

export const MARKDOWN_ERROR_CODES = {
  CONTENT_TOO_LARGE: "CONTENT_TOO_LARGE",
  INVALID_UTF8: "INVALID_UTF8",
} as const;

export type MarkdownErrorCode =
  (typeof MARKDOWN_ERROR_CODES)[keyof typeof MARKDOWN_ERROR_CODES];

export class MarkdownContentError extends Data.TaggedError(
  "MarkdownContentError"
)<{ readonly code: MarkdownErrorCode; readonly message: string }> {
  constructor(code: MarkdownErrorCode, message: string) {
    super({ code, message });
  }
}

export function isMarkdownFileName(fileName: string): boolean {
  return /\.(?:md|markdown)$/iu.test(fileName);
}

export function markdownContentByteLength(content: string): number {
  return new TextEncoder().encode(content).byteLength;
}

type Checked<A> = Result.Result<A, MarkdownContentError>;

export const checkMarkdownByteLength = (byteLength: number): Checked<number> =>
  byteLength > MARKDOWN_CONTENT_MAX_BYTES
    ? Result.fail(
        new MarkdownContentError(
          MARKDOWN_ERROR_CODES.CONTENT_TOO_LARGE,
          MARKDOWN_CONTENT_TOO_LARGE_MESSAGE
        )
      )
    : Result.succeed(byteLength);

export const checkMarkdownContent = (content: string): Checked<string> =>
  Result.map(
    checkMarkdownByteLength(markdownContentByteLength(content)),
    () => content
  );

export const checkMarkdownUtf8 = (bytes: Uint8Array): Checked<string> =>
  Result.try({
    try: () =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () =>
      new MarkdownContentError(
        MARKDOWN_ERROR_CODES.INVALID_UTF8,
        MARKDOWN_INVALID_UTF8_MESSAGE
      ),
  }).pipe(Result.flatMap(checkMarkdownContent));

// The same checks for code that isn't an Effect: they throw the refusal.

export const validateMarkdownByteLength = (byteLength: number): number =>
  Result.getOrThrow(checkMarkdownByteLength(byteLength));

export const validateMarkdownContent = (content: string): string =>
  Result.getOrThrow(checkMarkdownContent(content));

export const decodeMarkdownUtf8 = (bytes: Uint8Array): string =>
  Result.getOrThrow(checkMarkdownUtf8(bytes));
