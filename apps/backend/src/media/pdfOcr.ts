import { FILES_UPLOAD_MAX_BYTES } from "@teak/shared/files/storage";
import { Effect, Fiber } from "effect";
import { errorMessage } from "../errors";
import {
  INVALID_IMAGE_OUTPUT,
  imageText,
  toDataUrl,
} from "../images/imageMetadata";
import type { CoreEnv as Env } from "../index";
import { OpFailure } from "../ops/opFailure";
import {
  FILES_PDF_OCR_MAX_PAGES,
  type FilesPdfOcrResult,
  normalizeImageOcrText,
} from "../protocol";
import { FilesBucket } from "../services";
import { type PdfPagePicture, pdfPagePicture } from "./mediaJobs";
import { RendererDeclined } from "./rendererClient";

const NOTHING_READ: FilesPdfOcrResult = {
  pageCount: null,
  pagesRead: 0,
  text: "",
};

const readPage = ({ bytes, mediaType }: PdfPagePicture) =>
  imageText(toDataUrl(bytes, mediaType), "teak.ai.ocr.pdf").pipe(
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

/**
 * The words on a scan's first pages. Reading a page takes the model several
 * seconds, and drawing one a second or two, so each page is read while the
 * next is drawn. They're drawn in turn: the renderer takes one job at a time.
 * A failure stops the reads still running.
 */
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
    const reads: Fiber.Fiber<
      string,
      Effect.Error<ReturnType<typeof readPage>>
    >[] = [];
    let pageCount: number | null = null;
    for (let page = 1; page <= Math.min(limit, pageCount ?? 1); page++) {
      const rendered = yield* pdfPagePicture(env, sourceKey, page).pipe(
        Effect.catchIf(
          (error) => error instanceof RendererDeclined,
          () => Effect.succeed(null)
        )
      );
      if (!rendered) {
        break;
      }
      pageCount = rendered.pageCount ?? page;
      reads.push(yield* Effect.forkScoped(readPage(rendered)));
    }
    if (reads.length === 0) {
      return NOTHING_READ;
    }
    const texts = yield* Effect.forEach(reads, Fiber.join, {
      concurrency: "unbounded",
    });
    return {
      pageCount,
      pagesRead: reads.length,
      text: normalizeImageOcrText(texts.filter(Boolean).join("\n\n")) ?? "",
    };
  }).pipe(Effect.scoped);
