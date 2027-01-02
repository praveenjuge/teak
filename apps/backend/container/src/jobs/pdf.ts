import { join } from "node:path";
import { Effect } from "effect";
import { pdfInfoCommand, pdfPageCommand, pdfTextCommand } from "../args";
import type { JobError } from "../errors";
import { toolFailure, unsupported } from "../errors";
import { run } from "../exec";
import type { JobResult } from "../manifest";
import type { PdfPageParams, PdfTextParams } from "../params";
import { MAX_UTF8_BYTES_PER_CHAR } from "../protocol";
import { type JobContext, readOutput } from "./context";

const PAGES_LINE = /^Pages:\s+(\d+)\s*$/m;
const PASSWORD = /password/i;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function parsePageCount(pdfinfo: string): number | null {
  const match = PAGES_LINE.exec(pdfinfo);
  return match ? Number(match[1]) : null;
}

export function pngSize(
  bytes: Uint8Array
): { width: number; height: number } | null {
  if (
    bytes.byteLength < 24 ||
    !PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export function capText(
  text: string,
  maxChars: number
): { text: string; cut: boolean } {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return { text: trimmed, cut: false };
  }
  let units = 0;
  let chars = 0;
  for (const char of trimmed) {
    if (chars === maxChars) {
      break;
    }
    units += char.length;
    chars++;
  }
  return {
    text: trimmed.slice(0, units).trimEnd(),
    cut: units < trimmed.length,
  };
}

const pageCount = Effect.fn("pageCount")(function* (
  ctx: JobContext
): Effect.fn.Return<number, JobError> {
  const result = yield* run(pdfInfoCommand(ctx.dir, ctx.input), {
    deadlineEpochMs: ctx.deadlineEpochMs,
  });
  if (result.exitCode !== 0) {
    if (!result.timedOut && PASSWORD.test(result.stderr)) {
      return yield* Effect.fail(unsupported("The PDF is password protected"));
    }
    return yield* Effect.fail(toolFailure(result, "Could not read the PDF"));
  }
  const pages = parsePageCount(new TextDecoder().decode(result.stdout));
  if (!pages) {
    return yield* Effect.fail(unsupported("The PDF has no pages"));
  }
  return pages;
});

export const pdfPageJob = Effect.fn("pdfPageJob")(function* (
  ctx: JobContext,
  params: PdfPageParams
): Effect.fn.Return<JobResult, JobError> {
  const pages = yield* pageCount(ctx);
  if (params.page > pages) {
    return yield* Effect.fail(
      unsupported(`The PDF has no page ${params.page}`)
    );
  }
  const prefix = join(ctx.dir, "page");
  const { format, max, page } = params;
  const result = yield* run(
    pdfPageCommand(ctx.dir, ctx.input, max, prefix, page, format),
    {
      deadlineEpochMs: ctx.deadlineEpochMs,
    }
  );
  if (format === "jpeg") {
    const jpeg =
      result.exitCode === 0 ? yield* readOutput(`${prefix}.jpg`) : null;
    if (!jpeg) {
      return yield* Effect.fail(
        toolFailure(result, "Could not render the PDF")
      );
    }
    return {
      facts: null,
      parts: [{ name: "page", type: "image/jpeg", bytes: jpeg }],
      extra: { pageNumber: page, pages },
    };
  }
  const bytes =
    result.exitCode === 0 ? yield* readOutput(`${prefix}.png`) : null;
  const size = bytes ? pngSize(bytes) : null;
  if (!(bytes && size)) {
    return yield* Effect.fail(toolFailure(result, "Could not render the PDF"));
  }
  return {
    facts: null,
    parts: [{ name: "page", type: "image/png", bytes }],
    extra: { page: size, pageNumber: page, pages },
  };
});

export const pdfTextJob = Effect.fn("pdfTextJob")(function* (
  ctx: JobContext,
  params: PdfTextParams
): Effect.fn.Return<JobResult, JobError> {
  const pages = yield* pageCount(ctx);
  const maxBytes = (params.maxChars + 1) * MAX_UTF8_BYTES_PER_CHAR;
  const result = yield* run(
    pdfTextCommand(ctx.dir, ctx.input, params.maxPages),
    {
      deadlineEpochMs: ctx.deadlineEpochMs,
      stdout: { kind: "buffer", maxBytes, stopAtLimit: true },
    }
  );
  if (result.timedOut || !(result.exitCode === 0 || result.stdoutTruncated)) {
    return yield* Effect.fail(
      toolFailure(result, "Could not extract the PDF text")
    );
  }
  const { text, cut } = capText(
    new TextDecoder().decode(result.stdout),
    params.maxChars
  );
  return {
    facts: null,
    parts: [
      {
        name: "text",
        type: "text/plain; charset=utf-8",
        bytes: new TextEncoder().encode(text),
      },
    ],
    extra: {
      pages,
      truncated: cut || result.stdoutTruncated || pages > params.maxPages,
    },
  };
});
