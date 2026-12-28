import type {
  FilesCardTypeDecisionParams,
  FilesCardTypeDecisionResult,
  FilesLinkCategoryDecisionParams,
  FilesLinkCategoryDecisionResult,
  FilesVisualStylesDecisionParams,
  FilesVisualStylesDecisionResult,
} from "@teak/shared/files/decisions";
import type {
  FilesArchivePageParams,
  FilesArchivePageResult,
} from "@teak/shared/files/pageArchive";
import { PAGE_ARCHIVE_SCREENSHOT_MAX_BYTES } from "@teak/shared/files/pageArchive";
import { Effect, Schema } from "effect";
import { provideAi } from "../ai/aiEffect";
import {
  cardTypeDecision,
  linkCategoryDecision,
  visualStylesDecision,
  visualStylesForSource,
} from "../ai/decisions";
import { generateTextMetadata } from "../ai/textMetadata";
import { tryCall } from "../boundary/call";
import { errorMessage } from "../errors";
import { imageAnalysis } from "../images/imageAnalysis";
import {
  imageForAi,
  generateImageMetadata as imageMetadataForSource,
} from "../images/imageMetadata";
import {
  captureHtmlScreenshot,
  decodeHtmlParam,
  scrapeHtml,
} from "../media/browserRender";
import { RendererUnavailable } from "../media/containerPool";
import { linkPage, parseLinkPageParams } from "../media/linkPage";
import {
  animationPalette,
  audio,
  mediaProbe,
  pdfPage,
  videoFrame,
} from "../media/mediaJobs";
import { pdfOcr } from "../media/pdfOcr";
import { parseRemoteAssetParams, remoteAsset } from "../media/remoteAsset";
import { InvalidOpInput, OpFailure, opError } from "../opFailure";
import {
  derivedKeyParams,
  objectKeyParam,
  opInput,
  optionalDerivedKey,
  optionalString,
  optionalTitle,
  requiredString,
} from "../opParams";
import {
  archivePage,
  parseArchivePageParams,
} from "../pageArchive/archivePage";
import {
  extractArticleFromArchive,
  parseExtractArticleParams,
} from "../pageArchive/article";
import type {
  FilesAnimationPaletteParams,
  FilesAnimationPaletteResult,
  FilesBuildExportParams,
  FilesBuildExportResult,
  FilesCaptureScreenshotParams,
  FilesCaptureScreenshotResult,
  FilesCleanupPendingUploadsParams,
  FilesCleanupPendingUploadsResult,
  FilesExtractArticleParams,
  FilesExtractArticleResult,
  FilesExtractImportFilesParams,
  FilesExtractImportFilesResult,
  FilesHeadObjectResult,
  FilesImageAnalysisResult,
  FilesImageMetadataOpResult,
  FilesImageMetadataParams,
  FilesImportIndexParams,
  FilesImportIndexResult,
  FilesImportMarkdownParams,
  FilesImportMarkdownResult,
  FilesLinkPageParams,
  FilesLinkPageResult,
  FilesListObjectsParams,
  FilesListObjectsResult,
  FilesMediaProbeResult,
  FilesObjectKeyParams,
  FilesPdfOcrParams,
  FilesPdfOcrResult,
  FilesPdfThumbnailResult,
  FilesProcessAudioParams,
  FilesProcessAudioResult,
  FilesRemoteAssetParams,
  FilesRemoteAssetResult,
  FilesRenderThumbnailParams,
  FilesSourceKeyParams,
  FilesTextMetadataOpResult,
  FilesTextMetadataParams,
  FilesVideoFrameParams,
  FilesVideoFrameResult,
} from "../protocol";
import { FILES_PDF_OCR_MAX_PAGES, FILES_SCREENSHOT_SIZE } from "../protocol";
import {
  cleanupStalePendingUploads,
  freezeObjectOp,
  headObject,
  listObjects,
} from "../storage/objectOps";
import { extractZipEntries } from "../storage/zip";
import { buildExportIntoBucket } from "../workflows/export/archive";
import { importIndex, importMarkdown } from "../workflows/import/source";

import { type OpHandler, op } from "./op";

const readArchiveHtml = Effect.fnUntraced(function* (
  bucket: R2Bucket,
  key: string
) {
  const object = yield* tryCall({ try: () => bucket.get(key), catch: opError });
  if (!object) {
    return yield* new OpFailure("source_not_found");
  }
  if (object.size > PAGE_ARCHIVE_SCREENSHOT_MAX_BYTES) {
    yield* Effect.tryPromise(() => object.body.cancel()).pipe(Effect.ignore);
    return yield* new OpFailure("source_too_large");
  }
  return yield* Effect.tryPromise({ try: () => object.text(), catch: opError });
});

const generateImageMetadata: OpHandler<FilesImageMetadataOpResult> = (
  params,
  context
) =>
  Effect.gen(function* () {
    const { env, requestId } = context;
    const title = yield* optionalTitle(params);
    const sourceKey = yield* requiredString(params, "sourceKey");
    const origin = yield* context.origin;
    const image =
      params.visualStyles === true
        ? yield* imageForAi(env, origin, sourceKey)
        : undefined;
    const [metadata, visualStyles] = yield* Effect.all(
      [
        imageMetadataForSource(env, { image, origin, sourceKey, title }),
        image
          ? visualStylesDecision(image, title).pipe(
              Effect.catch((error) =>
                Effect.logWarning("[core-worker] visual styles failed", {
                  message: errorMessage(
                    error instanceof OpFailure ? error : error.cause
                  ),
                  requestId,
                }).pipe(Effect.as(null))
              )
            )
          : Effect.succeed(null),
      ],
      { concurrency: 2 }
    );
    return { ...metadata, ...(visualStyles ? { visualStyles } : {}) };
  }).pipe(provideAi(context.env));

const maxPagesInput = opInput(
  Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: FILES_PDF_OCR_MAX_PAGES })
  ),
  "invalid_max_pages"
);

const ocrPdf: OpHandler<FilesPdfOcrResult> = (params, { env }) =>
  Effect.gen(function* () {
    const maxPages = yield* maxPagesInput(
      params.maxPages ?? FILES_PDF_OCR_MAX_PAGES
    );
    const sourceKey = yield* requiredString(params, "sourceKey");
    return yield* pdfOcr(env, sourceKey, maxPages);
  }).pipe(provideAi(env));

const captureScreenshot: OpHandler<FilesCaptureScreenshotResult> = (
  params,
  { env }
) =>
  Effect.gen(function* () {
    const destinationKey = yield* objectKeyParam(params, "destinationKey");
    const browser = env.BROWSER;
    if (!browser) {
      return yield* new RendererUnavailable("browser_binding_missing");
    }
    const html =
      params.archiveKey === undefined
        ? yield* decodeHtmlParam(params.htmlGzipBase64)
        : yield* readArchiveHtml(
            env.BUCKET,
            yield* objectKeyParam(params, "archiveKey")
          );
    const jpeg = yield* captureHtmlScreenshot(browser, html);
    yield* Effect.tryPromise({
      try: () =>
        env.BUCKET.put(destinationKey, jpeg, {
          httpMetadata: { contentType: "image/jpeg" },
        }),
      catch: opError,
    });
    return {
      ...FILES_SCREENSHOT_SIZE,
      storedBytes: jpeg.length,
      storedContentType: "image/jpeg" as const,
    };
  });

const processAudioOp: OpHandler<FilesProcessAudioResult> = (params, { env }) =>
  Effect.gen(function* () {
    const mimeType = optionalString(params, "mimeType");
    if (
      typeof params.transcribe !== "boolean" ||
      (mimeType !== null && mimeType.length > 255)
    ) {
      return yield* new InvalidOpInput("invalid_audio_params");
    }
    const sourceKey = yield* objectKeyParam(params, "sourceKey");
    return yield* audio(env, {
      mimeType,
      sourceKey,
      transcribe: params.transcribe,
    });
  });

/** The ops only Workflows and queues run, in process (src/workflows/filesOps.ts). */
export const WORKFLOW_OPS = {
  "analyze-image": op<FilesSourceKeyParams, FilesImageAnalysisResult>(
    (params, { env, origin }) =>
      Effect.gen(function* () {
        const sourceKey = yield* requiredString(params, "sourceKey");
        return yield* imageAnalysis(env, sourceKey, yield* origin);
      })
  ),
  "archive-page": op<FilesArchivePageParams, FilesArchivePageResult>(
    (params, { env }) =>
      Effect.flatMap(parseArchivePageParams(params), (request) =>
        archivePage(env, request)
      )
  ),
  "build-export": op<FilesBuildExportParams, FilesBuildExportResult>(
    (params, { env }) =>
      Effect.gen(function* () {
        const manifestKey = yield* requiredString(params, "manifestKey");
        const artifactKey = yield* requiredString(params, "artifactKey");
        const fileName = yield* requiredString(params, "fileName");
        return yield* buildExportIntoBucket(
          env.BUCKET,
          manifestKey,
          artifactKey,
          fileName
        );
      })
  ),
  "capture-screenshot": op<
    FilesCaptureScreenshotParams,
    FilesCaptureScreenshotResult
  >(captureScreenshot),
  "cleanup-stale-pending-uploads": op<
    FilesCleanupPendingUploadsParams,
    FilesCleanupPendingUploadsResult
  >((params, { env }) => cleanupStalePendingUploads(env, params)),
  "decide-card-type": op<
    FilesCardTypeDecisionParams,
    FilesCardTypeDecisionResult
  >((params, { env }) => cardTypeDecision(params).pipe(provideAi(env))),
  "decide-link-category": op<
    FilesLinkCategoryDecisionParams,
    FilesLinkCategoryDecisionResult
  >((params, { env }) => linkCategoryDecision(params).pipe(provideAi(env))),
  "decide-visual-styles": op<
    FilesVisualStylesDecisionParams,
    FilesVisualStylesDecisionResult
  >((params, { env, origin }) =>
    Effect.gen(function* () {
      const sourceKey = yield* requiredString(params, "sourceKey");
      const title = yield* optionalTitle(params);
      return yield* visualStylesForSource(env, {
        origin: yield* origin,
        sourceKey,
        title,
      });
    }).pipe(provideAi(env))
  ),
  "extract-animation-palette": op<
    FilesAnimationPaletteParams,
    FilesAnimationPaletteResult
  >((params, { env }) =>
    Effect.flatMap(objectKeyParam(params, "sourceKey"), (sourceKey) =>
      animationPalette(env, sourceKey)
    )
  ),
  "extract-article": op<FilesExtractArticleParams, FilesExtractArticleResult>(
    (params, { env }) =>
      Effect.flatMap(parseExtractArticleParams(params), (request) =>
        extractArticleFromArchive(env, request)
      )
  ),
  "extract-import-files": op<
    FilesExtractImportFilesParams,
    FilesExtractImportFilesResult
  >((params, { env }) =>
    Effect.gen(function* () {
      if (!Array.isArray(params.entries)) {
        return yield* new InvalidOpInput("invalid_entries");
      }
      return yield* extractZipEntries(
        env.BUCKET,
        yield* requiredString(params, "archiveKey"),
        params.entries,
        optionalString(params, "sourceEtag") ?? undefined
      );
    })
  ),
  "extract-video-frame": op<FilesVideoFrameParams, FilesVideoFrameResult>(
    (params, { env }) =>
      Effect.gen(function* () {
        const keys = yield* derivedKeyParams(params);
        const scrubDestinationKey = yield* optionalDerivedKey(
          params,
          "scrubDestinationKey",
          keys
        );
        return yield* videoFrame(env, { ...keys, scrubDestinationKey });
      })
  ),
  "fetch-link-page": op<FilesLinkPageParams, FilesLinkPageResult>(
    (params, { env }) => {
      const browser = env.BROWSER;
      return Effect.flatMap(parseLinkPageParams(params), (request) =>
        linkPage(env, request, {
          ...(browser
            ? {
                scrape: (html: string, selectors: string[]) =>
                  scrapeHtml(browser, html, selectors),
              }
            : {}),
        })
      );
    }
  ),
  "freeze-object": op<FilesObjectKeyParams, { frozen: boolean }>(
    (params, { env }) => freezeObjectOp(env, params)
  ),
  "generate-image-metadata": op<
    FilesImageMetadataParams,
    FilesImageMetadataOpResult
  >(generateImageMetadata),
  "generate-link-metadata": op<
    FilesTextMetadataParams,
    FilesTextMetadataOpResult
  >((params, { env }) =>
    generateTextMetadata(env, "generate-link-metadata", params).pipe(
      Effect.mapError(opError)
    )
  ),
  "generate-text-metadata": op<
    FilesTextMetadataParams,
    FilesTextMetadataOpResult
  >((params, { env }) =>
    generateTextMetadata(env, "generate-text-metadata", params).pipe(
      Effect.mapError(opError)
    )
  ),
  "head-object": op<FilesObjectKeyParams, FilesHeadObjectResult>(
    (params, { env }) => headObject(env, params)
  ),
  "index-import-source": op<FilesImportIndexParams, FilesImportIndexResult>(
    (params, { env }) => importIndex(env.BUCKET, params)
  ),
  "list-objects": op<FilesListObjectsParams, FilesListObjectsResult>(
    (params, { env }) => listObjects(env, params)
  ),
  "ocr-pdf-pages": op<FilesPdfOcrParams, FilesPdfOcrResult>(ocrPdf),
  "probe-media": op<FilesSourceKeyParams, FilesMediaProbeResult>(
    (params, { env }) =>
      Effect.flatMap(objectKeyParam(params, "sourceKey"), (sourceKey) =>
        mediaProbe(env, sourceKey)
      )
  ),
  "process-audio": op<FilesProcessAudioParams, FilesProcessAudioResult>(
    processAudioOp
  ),
  "read-import-markdown": op<
    FilesImportMarkdownParams,
    FilesImportMarkdownResult
  >((params, { env }) => importMarkdown(env.BUCKET, params)),
  "render-pdf-thumbnail": op<
    FilesRenderThumbnailParams,
    FilesPdfThumbnailResult
  >((params, { env }) =>
    Effect.flatMap(derivedKeyParams(params), (keys) => pdfPage(env, keys))
  ),
  "store-remote-asset": op<FilesRemoteAssetParams, FilesRemoteAssetResult>(
    (params, { env }) =>
      Effect.flatMap(parseRemoteAssetParams(params), (request) =>
        remoteAsset(env, request)
      )
  ),
} as const;
