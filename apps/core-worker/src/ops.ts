import type { BrowserWorker } from "@cloudflare/puppeteer";
import { CRONS } from "@teak/shared/cronSchedules";
import type {
  FilesCardTypeDecisionParams,
  FilesCardTypeDecisionResult,
  FilesLinkCategoryDecisionParams,
  FilesLinkCategoryDecisionResult,
  FilesRelevanceParams,
  FilesRelevanceResult,
  FilesVisualStylesDecisionParams,
  FilesVisualStylesDecisionResult,
} from "@teak/shared/files/decisions";
import type {
  FilesEmbedUpsertParams,
  FilesEmbedUpsertResult,
  FilesVectorDeleteParams,
  FilesVectorDeleteResult,
  FilesVectorQueryParams,
  FilesVectorQueryResult,
  FilesVectorSimilarParams,
  FilesVectorSimilarResult,
} from "@teak/shared/files/embeddings";
import { VECTOR_DELETE_MAX_IDS } from "@teak/shared/files/embeddings";
import { FILES_IMPORT_MODES } from "@teak/shared/files/limits";
import type {
  FilesArchivePageParams,
  FilesArchivePageResult,
} from "@teak/shared/files/pageArchive";
import { PAGE_ARCHIVE_SCREENSHOT_MAX_BYTES } from "@teak/shared/files/pageArchive";
import { FILES_UPLOAD_MAX_BYTES } from "@teak/shared/files/storage";
import { Data, Effect, Schema } from "effect";
import { provideAi } from "./ai/aiEffect";
import type { AiGatewayEnv, WorkersAiBinding } from "./ai/aiGateway";
import { type AiUsageContext, withAiUsage } from "./ai/aiUsage";
import {
  cardTypeDecision,
  linkCategoryDecision,
  scoreRelevance,
  visualStylesDecision,
  visualStylesForSource,
} from "./ai/decisions";
import { generateTextMetadata } from "./ai/textMetadata";
import {
  embedUpsert,
  parseEmbedUpsertParams,
  parseVectorIdsParams,
  parseVectorQueryParams,
  parseVectorSimilarParams,
  vectorDelete,
  vectorQuery,
  vectorSimilar,
} from "./ai/vectors";
import { tryCall } from "./boundary/call";
import { errorMessage } from "./errors";
import { finalizeImage } from "./images/finalizeImage";
import { imageAnalysis } from "./images/imageAnalysis";
import {
  extractImageText,
  imageForAi,
  generateImageMetadata as imageMetadataForSource,
} from "./images/imageMetadata";
import { checkLinkOp } from "./linkCheck";
import {
  captureHtmlScreenshot,
  decodeHtmlParam,
  scrapeHtml,
} from "./media/browserRender";
import {
  type AcquireBrowser,
  createBrowserAcquirer,
} from "./media/browserSessions";
import { RendererUnavailable } from "./media/containerPool";
import { linkedPdf, parseLinkedPdfParams } from "./media/linkedPdf";
import { linkPage, parseLinkPageParams } from "./media/linkPage";
import {
  animationPalette,
  audio,
  mediaProbe,
  pdfPage,
  pdfText,
  videoFrame,
} from "./media/mediaJobs";
import { pdfOcr } from "./media/pdfOcr";
import { parseRemoteAssetParams, remoteAsset } from "./media/remoteAsset";
import { rendererHealth } from "./media/rendererClient";
import {
  InvalidOpInput,
  OpFailure,
  type OpInternal,
  opError,
} from "./opFailure";
import {
  derivedKeyParams,
  objectKeyParam,
  opInput,
  optionalDerivedKey,
  optionalString,
  optionalTitle,
  type RawOpParams,
  requiredString,
  sameUserKeys,
} from "./opParams";
import { archivePage, parseArchivePageParams } from "./pageArchive/archivePage";
import {
  extractArticleFromArchive,
  parseExtractArticleParams,
} from "./pageArchive/article";
import type {
  FilesAnimationPaletteParams,
  FilesAnimationPaletteResult,
  FilesBuildExportParams,
  FilesBuildExportResult,
  FilesCapabilities,
  FilesCaptureScreenshotParams,
  FilesCaptureScreenshotResult,
  FilesCleanupPendingUploadsParams,
  FilesCleanupPendingUploadsResult,
  FilesCompleteMultipartParams,
  FilesCreateMultipartParams,
  FilesExtractArticleParams,
  FilesExtractArticleResult,
  FilesExtractImportFilesParams,
  FilesExtractImportFilesResult,
  FilesFinalizeImageParams,
  FilesFinalizeImageResult,
  FilesFinalizeUploadParams,
  FilesFinalizeUploadResult,
  FilesHeadObjectResult,
  FilesImageAnalysisResult,
  FilesImageMetadataOpResult,
  FilesImageMetadataParams,
  FilesImageTextResult,
  FilesImportIndexParams,
  FilesImportIndexResult,
  FilesImportMarkdownParams,
  FilesImportMarkdownResult,
  FilesInspectParams,
  FilesInspectResult,
  FilesLinkCheckParams,
  FilesLinkCheckResult,
  FilesLinkedPdfParams,
  FilesLinkedPdfResult,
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
  FilesStoredObject,
  FilesStoreOnboardingFilesParams,
  FilesStoreOnboardingFilesResult,
  FilesTextMetadataOpResult,
  FilesTextMetadataParams,
  FilesVideoFrameParams,
  FilesVideoFrameResult,
} from "./protocol";
import {
  DISPATCH_ITEM_TYPES,
  FILES_PDF_OCR_MAX_PAGES,
  FILES_SCREENSHOT_SIZE,
  FilesOpError,
  isFilesInspectMode,
} from "./protocol";
import { uuidUnsafe } from "./services/crypto";
import { runObserved } from "./services/observability";
import { type InspectRequest, inspection } from "./storage/inspect";
import {
  abortMultipart,
  cleanupStalePendingUploads,
  completeMultipart,
  createMultipart,
  deleteObject,
  deleteObjects,
  finalizeUpload,
  freezeObjectOp,
  headObject,
  listObjects,
} from "./storage/objectOps";
import {
  parseStoreOnboardingFilesParams,
  storeOnboardingFiles,
} from "./storage/onboardingFiles";
import { extractZipEntries } from "./storage/zip";
import { reportInternalOpError } from "./telemetry";
import type { VaultCallsEnv } from "./workflows/backend";
import type { WorkflowBindingsEnv } from "./workflows/dispatch";
import { buildExportIntoBucket } from "./workflows/export/archive";
import { importIndex, importMarkdown } from "./workflows/import/source";

export const getFilesOpObjectKey = (params: unknown): string => {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return "";
  }
  const record = params as Record<string, unknown>;
  const singleKeyParams = [
    "key",
    "sourceKey",
    "archiveKey",
    "artifactKey",
    "manifestKey",
  ];
  for (const name of singleKeyParams) {
    const value = record[name];
    if (typeof value === "string") {
      return value;
    }
  }
  return Array.isArray(record.keys) && typeof record.keys[0] === "string"
    ? record.keys[0]
    : "";
};

export interface FilesOpsEnv
  extends AiGatewayEnv,
    VaultCallsEnv,
    WorkflowBindingsEnv {
  AI?: WorkersAiBinding;
  /** `true` pauses every AI step (see `ai/aiGate.ts`). A secret. */
  AI_PAUSED?: string;
  ASSETS?: Fetcher;
  BROWSER?: BrowserWorker;
  BUCKET: R2Bucket;
  CARD_VECTORS_0?: Vectorize;
  FILES_BASE?: string;
  FILES_SIGNING_SECRET: string;
  IMAGES?: ImagesBinding;
  /** `true` stops fetching link pages for previews. A secret. */
  LINK_FETCH_PAUSED?: string;
  LINK_FETCHER?: DurableObjectNamespace;
  LINK_FETCHER_INSTANCES?: string;
  LINK_PAGE_CACHE?: KVNamespace;
  MEDIA_RENDERER?: DurableObjectNamespace;
  MEDIA_RENDERER_INSTANCES?: string;
  OBJECT_GATES?: DurableObjectNamespace;
  POSTHOG_PROJECT_TOKEN?: string;
}

interface OpContext {
  ctx?: Pick<ExecutionContext, "waitUntil">;
  env: FilesOpsEnv;
  /**
   * The Worker's own origin, for its signed image URLs. Fails without one
   * (an in-process call on a Worker without FILES_BASE).
   */
  readonly origin: Effect.Effect<string, OpFailure | OpInternal>;
  requestId: string;
}

const opContext = ({
  origin,
  ...context
}: Omit<OpContext, "origin"> & { origin: string | undefined }): OpContext => ({
  ...context,
  origin: origin
    ? Effect.succeed(origin)
    : Effect.fail(opError(new Error("files_public_origin_not_configured"))),
});

/** Reads one op's params, refusing what it can't take, and runs the op. */
type OpHandler<Result> = (
  params: RawOpParams,
  context: OpContext
) => Effect.Effect<Result, OpFailure | { readonly cause: unknown }>;

interface OpDefinition<Params, Result> {
  readonly run: OpHandler<Result>;
  /** Never set: carries the op's params type. */
  readonly types?: (params: Params) => Result;
}

const op = <Params, Result>(
  run: OpHandler<Result>
): OpDefinition<Params, Result> => ({ run });

const MAX_INSPECT_BYTES = 64 * 1024 * 1024;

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

const browserAcquirer = (
  env: FilesOpsEnv
): Effect.Effect<AcquireBrowser, RendererUnavailable> => {
  const binding = env.BROWSER;
  if (!binding) {
    return Effect.fail(new RendererUnavailable("browser_binding_missing"));
  }
  return Effect.succeed(
    Effect.tryPromise({
      try: () => import("@cloudflare/puppeteer"),
      catch: opError,
    }).pipe(
      Effect.flatMap(({ default: puppeteer }) =>
        createBrowserAcquirer(puppeteer, binding)
      )
    )
  );
};

const inspectRequestFor = (
  params: RawOpParams,
  mode: Exclude<FilesInspectParams["mode"], "pdf">,
  maxBytes: number
): InspectRequest => {
  if (mode === "zip") {
    return { formatId: optionalString(params, "formatId") ?? "", mode };
  }
  return mode === "css"
    ? { maxBytes, mode }
    : { maxBytes, mode, rtf: params.rtf === true };
};

const inspect: OpHandler<FilesInspectResult> = (params, { env }) =>
  Effect.gen(function* () {
    const maxBytes = params.maxBytes;
    const mode = yield* requiredString(params, "mode");
    if (
      !isFilesInspectMode(mode) ||
      typeof maxBytes !== "number" ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes <= 0 ||
      maxBytes > (mode === "pdf" ? FILES_UPLOAD_MAX_BYTES : MAX_INSPECT_BYTES)
    ) {
      return yield* new InvalidOpInput("invalid_inspect_params");
    }
    if (mode === "pdf") {
      const sourceKey = yield* objectKeyParam(params, "sourceKey");
      return yield* pdfText(env, sourceKey, maxBytes);
    }
    return yield* inspection(
      env.BUCKET,
      yield* requiredString(params, "sourceKey"),
      inspectRequestFor(params, mode, maxBytes)
    );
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
    const acquire = yield* browserAcquirer(env);
    const html =
      params.archiveKey === undefined
        ? yield* decodeHtmlParam(params.htmlGzipBase64)
        : yield* readArchiveHtml(
            env.BUCKET,
            yield* objectKeyParam(params, "archiveKey")
          );
    const jpeg = yield* captureHtmlScreenshot(acquire, html);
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

const OPS = {
  capabilities: op<{ checkRenderer?: boolean }, FilesCapabilities>(
    (params, { env }) =>
      Effect.gen(function* () {
        return {
          dispatchItems: DISPATCH_ITEM_TYPES,
          importModes: FILES_IMPORT_MODES,
          crons: [CRONS.sweepStalePendingUploads.name],
          ai: Boolean(env.AI),
          browser: Boolean(env.BROWSER),
          images: Boolean(env.IMAGES),
          renderer: Boolean(env.MEDIA_RENDERER),
          fetcher: Boolean(env.LINK_FETCHER),
          vectors: Boolean(env.CARD_VECTORS_0),
          workflows: Boolean(env.USER_VAULT && env.CARD_PROCESSING),
          vectorTypes: true,
          onboardingFiles: Boolean(env.ASSETS),
          ...(params.checkRenderer === true ? yield* rendererHealth(env) : {}),
        } as const;
      })
  ),
  "abort-multipart": op<{ key: string; uploadId: string }, { aborted: true }>(
    (params, { env }) => abortMultipart(env, params)
  ),
  "check-link": op<FilesLinkCheckParams, FilesLinkCheckResult>(
    (params, { env }) => checkLinkOp(env, params)
  ),
  "complete-multipart": op<FilesCompleteMultipartParams, FilesStoredObject>(
    (params, { env }) => completeMultipart(env, params)
  ),
  "create-multipart": op<
    FilesCreateMultipartParams,
    { key: string; uploadId: string }
  >((params, { env }) => createMultipart(env, params)),
  "delete-object": op<FilesObjectKeyParams, { deleted: true }>(
    (params, { env }) => deleteObject(env, params)
  ),
  "delete-objects": op<{ keys: string[] }, { deleted: number }>(
    (params, { env }) => deleteObjects(env, params)
  ),
  "embed-upsert": op<FilesEmbedUpsertParams, FilesEmbedUpsertResult>(
    (params, { env }) =>
      Effect.flatMap(parseEmbedUpsertParams(params), (request) =>
        embedUpsert(env, request)
      ).pipe(provideAi(env))
  ),
  "extract-image-text": op<FilesSourceKeyParams, FilesImageTextResult>(
    (params, { env, origin }) =>
      Effect.gen(function* () {
        const sourceKey = yield* requiredString(params, "sourceKey");
        return yield* extractImageText(env, {
          origin: yield* origin,
          sourceKey,
        });
      }).pipe(provideAi(env))
  ),
  "finalize-image-upload": op<
    FilesFinalizeImageParams,
    FilesFinalizeImageResult
  >((params, { env, origin }) =>
    Effect.gen(function* () {
      const keys = yield* sameUserKeys(params);
      return yield* finalizeImage(
        env,
        {
          ...keys,
          expectedEtag: optionalString(params, "expectedEtag") ?? undefined,
          expectedSize:
            typeof params.expectedSize === "number"
              ? params.expectedSize
              : undefined,
        },
        yield* origin
      );
    })
  ),
  "finalize-upload": op<FilesFinalizeUploadParams, FilesFinalizeUploadResult>(
    (params, { env }) => finalizeUpload(env, params)
  ),
  inspect: op<FilesInspectParams, FilesInspectResult>(inspect),
  "score-relevance": op<FilesRelevanceParams, FilesRelevanceResult>(
    (params, { env }) => scoreRelevance(env, params).pipe(provideAi(env))
  ),
  "store-linked-pdf": op<FilesLinkedPdfParams, FilesLinkedPdfResult>(
    (params, { env }) =>
      Effect.flatMap(parseLinkedPdfParams(params), (request) =>
        linkedPdf(env, request)
      )
  ),
  "store-onboarding-files": op<
    FilesStoreOnboardingFilesParams,
    FilesStoreOnboardingFilesResult
  >((params, { env }) =>
    Effect.flatMap(parseStoreOnboardingFilesParams(params), (request) =>
      storeOnboardingFiles(env, request)
    )
  ),
  "vector-delete": op<FilesVectorDeleteParams, FilesVectorDeleteResult>(
    (params, { env }) =>
      Effect.flatMap(
        parseVectorIdsParams(params, VECTOR_DELETE_MAX_IDS),
        (request) => vectorDelete(env, request)
      )
  ),
  "vector-query": op<FilesVectorQueryParams, FilesVectorQueryResult>(
    (params, { env }) =>
      Effect.flatMap(parseVectorQueryParams(params), (request) =>
        vectorQuery(env, request)
      ).pipe(provideAi(env))
  ),
  "vector-similar": op<FilesVectorSimilarParams, FilesVectorSimilarResult>(
    (params, { env }) =>
      Effect.flatMap(parseVectorSimilarParams(params), (request) =>
        vectorSimilar(env, request)
      )
  ),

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
    (params, { env }) =>
      Effect.flatMap(parseLinkPageParams(params), (request) =>
        linkPage(env, request, {
          ...(env.BROWSER
            ? {
                scrape: (html: string, selectors: string[]) =>
                  Effect.flatMap(browserAcquirer(env), (acquire) =>
                    scrapeHtml(acquire, html, selectors)
                  ),
              }
            : {}),
        })
      )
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

export type FilesOp = keyof typeof OPS;

export type FilesOpParams<Op extends FilesOp> = Op extends unknown
  ? (typeof OPS)[Op] extends OpDefinition<infer Params, unknown>
    ? Params
    : never
  : never;

export type FilesOpResult<Op extends FilesOp> = Op extends unknown
  ? (typeof OPS)[Op] extends OpDefinition<never, infer Result>
    ? Result
    : never
  : never;

export const isFilesOp = (value: unknown): value is FilesOp =>
  typeof value === "string" && Object.hasOwn(OPS, value);

const aiUsageParam = (value: unknown): AiUsageContext | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const { userId } = value as Record<string, unknown>;
  return typeof userId === "string" && userId.length > 0 && userId.length <= 200
    ? { userId }
    : null;
};

export interface RunOpOptions {
  ctx?: Pick<ExecutionContext, "waitUntil">;
  origin: string | undefined;
}

export class OpReportFailed extends Data.TaggedError("OpReportFailed")<{
  readonly cause: unknown;
}> {}

/**
 * Runs one op and answers its result. A failure on purpose fails with
 * `FilesOpError` with the op's code; anything unexpected is logged,
 * reported and fails as a retryable INTERNAL.
 */
export const opRun = <Op extends FilesOp>(
  env: FilesOpsEnv,
  op: Op,
  params: FilesOpParams<Op>,
  { ctx, origin }: RunOpOptions
): Effect.Effect<FilesOpResult<Op>, FilesOpError | OpReportFailed> => {
  if (!isFilesOp(op)) {
    return Effect.fail(
      new FilesOpError({
        code: "UNSUPPORTED",
        detail: "unsupported_operation",
        retryable: false,
      })
    );
  }
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return Effect.fail(
      new FilesOpError({
        code: "INVALID_INPUT",
        detail: "invalid_params",
        retryable: false,
      })
    );
  }
  const requestId = uuidUnsafe();
  // Who the op's AI calls count against travels beside its params; the op
  // itself never reads it.
  const { aiUsage, ...rest } = params as RawOpParams;
  const handler = OPS[op].run as OpHandler<FilesOpResult<Op>>;
  const usage = aiUsageParam(aiUsage);
  const answer = Effect.suspend(() =>
    handler(rest, opContext({ ctx, env, origin, requestId }))
  );
  return (usage ? withAiUsage(usage)(answer) : answer).pipe(
    Effect.mapError((error) =>
      error instanceof OpFailure ? error : opError(error.cause)
    ),
    Effect.catchDefect((opDefect) => Effect.fail(opError(opDefect))),
    Effect.catchTag("OpFailure", (failure) => {
      const { code, retryable } = failure.answer;
      const failed = Effect.fail(
        new FilesOpError({
          aiFacts: failure.aiFacts,
          code,
          detail: failure.message,
          retryable,
        })
      );
      return code === "RENDERER_UNAVAILABLE"
        ? Effect.logWarning("[core-worker] renderer unavailable", {
            message: failure.message,
            op,
            requestId,
          }).pipe(Effect.andThen(failed))
        : failed;
    }),
    Effect.catchTag("OpInternal", ({ cause }) => {
      // Error objects serialize to {} in Workers logs, so log their fields.
      return Effect.logError("[core-worker] operation failed", {
        message: cause instanceof Error ? cause.message : "internal_error",
        op,
        requestId,
        stack: cause instanceof Error ? cause.stack : undefined,
      }).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: () =>
              reportInternalOpError(
                env,
                ctx,
                op,
                cause,
                getFilesOpObjectKey(rest)
              ),
            catch: (cause) => new OpReportFailed({ cause }),
          }).pipe(
            Effect.andThen(
              Effect.fail(
                new FilesOpError({
                  code: "INTERNAL",
                  detail: "internal_operation_failed",
                  retryable: true,
                })
              )
            )
          )
        )
      );
    })
  );
};

/**
 * {@link opRun} for a Promise caller: rejects with the `FilesOpError`, or
 * with the report's own error when reporting an internal failure threw.
 */
export const runOp = <Op extends FilesOp>(
  env: FilesOpsEnv,
  op: Op,
  params: FilesOpParams<Op>,
  options: RunOpOptions
): Promise<FilesOpResult<Op>> =>
  runObserved(
    opRun(env, op, params, options).pipe(
      Effect.mapError((error) =>
        error instanceof OpReportFailed ? error.cause : error
      )
    )
  );
