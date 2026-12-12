import { FILES_UPLOAD_MAX_BYTES } from "@teak/shared/files/storage";
import { Effect } from "effect";
import { runAi } from "../ai/aiEffect";
import { errorMessage } from "../errors";
import {
  INVALID_IMAGE_OUTPUT,
  imageText,
  toDataUrl,
} from "../images/imageMetadata";
import type { CoreEnv as Env } from "../index";
import { OpFailure } from "../opFailure";
import {
  FILES_PDF_OCR_MAX_PAGES,
  type FilesPdfOcrResult,
  normalizeImageOcrText,
} from "../protocol";
import { FilesBucket } from "../services";
import { pdfPageBytes } from "./mediaJobs";
import { RendererDeclined } from "./rendererClient";

const NOTHING_READ: FilesPdfOcrResult = {
  pageCount: null,
  pagesRead: 0,
  text: "",
};

const readPage = (png: Uint8Array) =>
  imageText(toDataUrl(png, "image/png"), "teak.ai.ocr.pdf").pipe(
    Effect.catchIf(
      (error) => {
        const message = errorMessage(
          error instanceof OpFailure ? error : error.cause
        );
        return (
          message === INVALID_IMAGE_OUTPUT ||
          message === "malformed_workers_ai_response"
        );
      },
      () => Effect.succeed("")
    )
  );

export const pdfOcr = (env: Env, sourceKey: string, maxPages: number) =>
  Effect.gen(function* () {
    const head = yield* FilesBucket.use((files) => files.head(sourceKey)).pipe(
      Effect.provide(FilesBucket.layer(env.BUCKET))
    );
    if (!head) {
      return yield* new OpFailure("source_not_found");
    }
    if (head.size > FILES_UPLOAD_MAX_BYTES) {
      return NOTHING_READ;
    }
    const limit = Math.min(Math.max(1, maxPages), FILES_PDF_OCR_MAX_PAGES);
    const texts: string[] = [];
    let pageCount: number | null = null;
    let pagesRead = 0;
    for (let page = 1; page <= Math.min(limit, pageCount ?? 1); page++) {
      const rendered = yield* pdfPageBytes(env, sourceKey, page).pipe(
        Effect.catchIf(
          (error) => error instanceof RendererDeclined,
          () => Effect.succeed(null)
        )
      );
      if (!rendered) {
        break;
      }
      pageCount = rendered.pageCount ?? page;
      const text = yield* readPage(rendered.png);
      pagesRead += 1;
      if (text) {
        texts.push(text);
      }
    }
    if (pagesRead === 0) {
      return NOTHING_READ;
    }
    return {
      pageCount,
      pagesRead,
      text: normalizeImageOcrText(texts.join("\n\n")) ?? "",
    };
  });

export const ocrPdfPages = (
  env: Env,
  sourceKey: string,
  maxPages: number
): Promise<FilesPdfOcrResult> => runAi(env, pdfOcr(env, sourceKey, maxPages));
