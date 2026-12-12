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
import { Data, Effect } from "effect";
import { provideAi } from "./ai/aiEffect";
import type { AiGatewayEnv, WorkersAiBinding } from "./ai/aiGateway";
import { type AiUsageContext, runWithAiUsage } from "./ai/aiUsage";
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
import { finalizeImageUpload } from "./images/finalizeImage";
import { analyzeImage } from "./images/imageAnalysis";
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
import { parseLinkedPdfParams, storeLinkedPdf } from "./media/linkedPdf";
import { fetchLinkPage, parseLinkPageParams } from "./media/linkPage";
import {
  extractAnimationPalette,
  extractPdfTextViaRenderer,
  extractVideoFrame,
  probeMediaObject,
  processAudio,
  renderPdfPage,
} from "./media/mediaJobs";
import { pdfOcr } from "./media/pdfOcr";
import { parseRemoteAssetParams, storeRemoteAsset } from "./media/remoteAsset";
import { checkRendererHealth } from "./media/rendererClient";
import { InvalidOpInput, OpFailure, opError, runOpEffect } from "./opFailure";
import {
  derivedKeyParams,
  objectKeyParam,
  optionalDerivedKey,
  optionalString,
  optionalTitle,
  type RawOpParams,
  requiredString,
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
import { type InspectRequest, runInspect } from "./storage/inspect";
import {
  abortMultipartOp,
  cleanupStalePendingUploads,
  completeMultipart,
  createMultipart,
  deleteObject,
  deleteObjects,
  finalizeImageKeys,
  finalizeUploadOp,
  freezeObjectOp,
  headObject,
  listObjects,
} from "./storage/objectOps";
import {
  onboardingFiles,
  parseStoreOnboardingFilesParams,
} from "./storage/onboardingFiles";
import { extractZipEntriesEffect } from "./storage/zip";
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

/** What every op handler runs with besides its params. */
interface OpContext {
  ctx?: Pick<ExecutionContext, "waitUntil">;
  env: FilesOpsEnv;
  /**
   * The Worker's own origin, for its signed image URLs. Reading it without
   * one (an in-process call on a Worker without FILES_BASE) throws.
   */
  readonly origin: string;
  requestId: string;
}

const opContext = ({
  origin,
  ...context
}: Omit<OpContext, "origin"> & { origin: string | undefined }): OpContext => ({
  ...context,
  get origin() {
    if (!origin) {
      throw new Error("files_public_origin_not_configured");
    }
    return origin;
  },
});

/** Reads one op's params, refusing what it can't take, and runs the op. */
/**
 * An op's handler: a Promise, or an Effect that fails with `OpFailure` or
 * with an error carrying the `cause` an internal failure reports.
 */
type OpHandler<Result> = (
  params: RawOpParams,
  context: OpContext
) =>
  | Promise<Result>
  | Effect.Effect<Result, OpFailure | { readonly cause: unknown }>;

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

const browserAcquirer = (env: FilesOpsEnv): AcquireBrowser => {
  const binding = env.BROWSER;
  if (!binding) {
    throw new RendererUnavailable("browser_binding_missing");
  }
  return () =>
    runOpEffect(
      Effect.tryPromise({
        try: () => import("@cloudflare/puppeteer"),
        catch: opError,
      }).pipe(
        Effect.flatMap(({ default: puppeteer }) =>
          Effect.tryPromise({
            try: createBrowserAcquirer(puppeteer, binding),
            catch: opError,
          })
        )
      )
    );
};

const inspect: OpHandler<FilesInspectResult> = (params, { env }) => {
  const maxBytes = params.maxBytes;
  const mode = requiredString(params, "mode");
  if (
    !isFilesInspectMode(mode) ||
    typeof maxBytes !== "number" ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > (mode === "pdf" ? FILES_UPLOAD_MAX_BYTES : MAX_INSPECT_BYTES)
  ) {
    throw new InvalidOpInput("invalid_inspect_params");
  }
  if (mode === "pdf") {
    return extractPdfTextViaRenderer(
      env,
      objectKeyParam(params, "sourceKey"),
      maxBytes
    );
  }
  let inspectRequest: InspectRequest;
  if (mode === "zip") {
    inspectRequest = {
      formatId: optionalString(params, "formatId") ?? "",
      mode,
    };
  } else if (mode === "css") {
    inspectRequest = { maxBytes, mode };
  } else {
    inspectRequest = { maxBytes, mode, rtf: params.rtf === true };
  }
  return runInspect(
    env.BUCKET,
    requiredString(params, "sourceKey"),
    inspectRequest
  );
};

const generateImageMetadata: OpHandler<FilesImageMetadataOpResult> = (
  params,
  { env, origin, requestId }
) => {
  const title = optionalTitle(params);
  const sourceKey = requiredString(params, "sourceKey");
  return provideAi(
    env,
    Effect.gen(function* () {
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
    })
  );
};

const ocrPdf: OpHandler<FilesPdfOcrResult> = (params, { env }) => {
  const maxPages = params.maxPages ?? FILES_PDF_OCR_MAX_PAGES;
  if (
    !Number.isInteger(maxPages) ||
    (maxPages as number) < 1 ||
    (maxPages as number) > FILES_PDF_OCR_MAX_PAGES
  ) {
    throw new InvalidOpInput("invalid_max_pages");
  }
  return provideAi(
    env,
    pdfOcr(env, requiredString(params, "sourceKey"), maxPages as number)
  );
};

const captureScreenshot: OpHandler<FilesCaptureScreenshotResult> = (
  params,
  { env }
) => {
  const destinationKey = objectKeyParam(params, "destinationKey");
  const acquire = browserAcquirer(env);
  const read =
    params.archiveKey === undefined
      ? Effect.tryPromise({
          try: () => decodeHtmlParam(params.htmlGzipBase64),
          catch: opError,
        })
      : readArchiveHtml(env.BUCKET, objectKeyParam(params, "archiveKey"));
  return Effect.gen(function* () {
    const html = yield* read;
    const jpeg = yield* Effect.tryPromise({
      try: () => captureHtmlScreenshot(acquire, html),
      catch: opError,
    });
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
};

const processAudioOp: OpHandler<FilesProcessAudioResult> = (
  params,
  { env }
) => {
  const mimeType = optionalString(params, "mimeType");
  if (
    typeof params.transcribe !== "boolean" ||
    (mimeType !== null && mimeType.length > 255)
  ) {
    throw new InvalidOpInput("invalid_audio_params");
  }
  return processAudio(env, {
    mimeType,
    sourceKey: objectKeyParam(params, "sourceKey"),
    transcribe: params.transcribe,
  });
};

/**
 * Every op the Worker runs, with its params and result: the backend's, which
 * `CoreOps` (src/index.ts) serves over the `CORE` self-binding, and the ones
 * only the Worker's own workflows, queues and crons run, in process.
 */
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
          ...(params.checkRenderer === true
            ? yield* Effect.tryPromise({
                try: () => checkRendererHealth(env),
                catch: opError,
              })
            : {}),
        } as const;
      })
  ),
  "abort-multipart": op<{ key: string; uploadId: string }, { aborted: true }>(
    (params, { env }) => abortMultipartOp(env, params)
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
    (params, { env }) => embedUpsert(env, parseEmbedUpsertParams(params))
  ),
  "extract-image-text": op<FilesSourceKeyParams, FilesImageTextResult>(
    (params, { env, origin }) =>
      provideAi(
        env,
        extractImageText(env, {
          origin,
          sourceKey: requiredString(params, "sourceKey"),
        })
      )
  ),
  "finalize-image-upload": op<
    FilesFinalizeImageParams,
    FilesFinalizeImageResult
  >((params, { env, origin }) =>
    finalizeImageUpload(
      env,
      {
        ...finalizeImageKeys(params),
        expectedEtag: optionalString(params, "expectedEtag") ?? undefined,
        expectedSize:
          typeof params.expectedSize === "number"
            ? params.expectedSize
            : undefined,
      },
      origin
    )
  ),
  "finalize-upload": op<FilesFinalizeUploadParams, FilesFinalizeUploadResult>(
    (params, { env }) => finalizeUploadOp(env, params)
  ),
  inspect: op<FilesInspectParams, FilesInspectResult>(inspect),
  "score-relevance": op<FilesRelevanceParams, FilesRelevanceResult>(
    (params, { env }) => scoreRelevance(env, params)
  ),
  "store-linked-pdf": op<FilesLinkedPdfParams, FilesLinkedPdfResult>(
    (params, { env }) => storeLinkedPdf(env, parseLinkedPdfParams(params))
  ),
  "store-onboarding-files": op<
    FilesStoreOnboardingFilesParams,
    FilesStoreOnboardingFilesResult
  >((params, { env }) =>
    onboardingFiles(env, parseStoreOnboardingFilesParams(params))
  ),
  "vector-delete": op<FilesVectorDeleteParams, FilesVectorDeleteResult>(
    (params, { env }) =>
      vectorDelete(env, parseVectorIdsParams(params, VECTOR_DELETE_MAX_IDS))
  ),
  "vector-query": op<FilesVectorQueryParams, FilesVectorQueryResult>(
    (params, { env }) => vectorQuery(env, parseVectorQueryParams(params))
  ),
  "vector-similar": op<FilesVectorSimilarParams, FilesVectorSimilarResult>(
    (params, { env }) => vectorSimilar(env, parseVectorSimilarParams(params))
  ),

  "analyze-image": op<FilesSourceKeyParams, FilesImageAnalysisResult>(
    (params, { env, origin }) =>
      analyzeImage(env, requiredString(params, "sourceKey"), origin)
  ),
  "archive-page": op<FilesArchivePageParams, FilesArchivePageResult>(
    (params, { env }) => archivePage(env, parseArchivePageParams(params))
  ),
  "build-export": op<FilesBuildExportParams, FilesBuildExportResult>(
    (params, { env }) =>
      buildExportIntoBucket(
        env.BUCKET,
        requiredString(params, "manifestKey"),
        requiredString(params, "artifactKey"),
        requiredString(params, "fileName")
      )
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
  >((params, { env }) => provideAi(env, cardTypeDecision(params))),
  "decide-link-category": op<
    FilesLinkCategoryDecisionParams,
    FilesLinkCategoryDecisionResult
  >((params, { env }) => provideAi(env, linkCategoryDecision(params))),
  "decide-visual-styles": op<
    FilesVisualStylesDecisionParams,
    FilesVisualStylesDecisionResult
  >((params, { env, origin }) =>
    provideAi(
      env,
      visualStylesForSource(env, {
        origin,
        sourceKey: requiredString(params, "sourceKey"),
        title: optionalTitle(params),
      })
    )
  ),
  "extract-animation-palette": op<
    FilesAnimationPaletteParams,
    FilesAnimationPaletteResult
  >((params, { env }) =>
    extractAnimationPalette(env, objectKeyParam(params, "sourceKey"))
  ),
  "extract-article": op<FilesExtractArticleParams, FilesExtractArticleResult>(
    (params, { env }) =>
      extractArticleFromArchive(env, parseExtractArticleParams(params))
  ),
  "extract-import-files": op<
    FilesExtractImportFilesParams,
    FilesExtractImportFilesResult
  >((params, { env }) => {
    if (!Array.isArray(params.entries)) {
      throw new InvalidOpInput("invalid_entries");
    }
    return extractZipEntriesEffect(
      env.BUCKET,
      requiredString(params, "archiveKey"),
      params.entries,
      optionalString(params, "sourceEtag") ?? undefined
    );
  }),
  "extract-video-frame": op<FilesVideoFrameParams, FilesVideoFrameResult>(
    (params, { env }) => {
      const keys = derivedKeyParams(params);
      return extractVideoFrame(env, {
        ...keys,
        scrubDestinationKey: optionalDerivedKey(
          params,
          "scrubDestinationKey",
          keys
        ),
      });
    }
  ),
  "fetch-link-page": op<FilesLinkPageParams, FilesLinkPageResult>(
    (params, { env }) =>
      fetchLinkPage(env, parseLinkPageParams(params), {
        ...(env.BROWSER
          ? {
              scrape: (html: string, selectors: string[]) =>
                scrapeHtml(browserAcquirer(env), html, selectors),
            }
          : {}),
      })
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
      probeMediaObject(env, objectKeyParam(params, "sourceKey"))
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
  >((params, { env }) => renderPdfPage(env, derivedKeyParams(params))),
  "store-remote-asset": op<FilesRemoteAssetParams, FilesRemoteAssetResult>(
    (params, { env }) => storeRemoteAsset(env, parseRemoteAssetParams(params))
  ),
} as const;

/** Every op the Worker runs. */
export type FilesOp = keyof typeof OPS;

/** What an op is sent (for a union of ops, any one of theirs). */
export type FilesOpParams<Op extends FilesOp> = Op extends unknown
  ? (typeof OPS)[Op] extends OpDefinition<infer Params, unknown>
    ? Params
    : never
  : never;

/** What an op answers with (for a union of ops, any one of theirs). */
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
  /** The Worker's own origin (FILES_BASE), for its signed image URLs. */
  origin: string | undefined;
}

/** Reporting an internal op failure threw; the op answers with that error. */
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
  const run = () => handler(rest, opContext({ ctx, env, origin, requestId }));
  // Promise handlers start inside the caller's store. Native handlers capture
  // attribution there, then run in this fiber with its cancellation and scope.
  const answered = Effect.suspend(() => {
    const answer = usage ? runWithAiUsage(usage, run) : run();
    return Effect.isEffect(answer)
      ? answer.pipe(
          Effect.mapError((error) =>
            error instanceof OpFailure ? error : opError(error.cause)
          )
        )
      : Effect.tryPromise({ try: () => answer, catch: opError });
  }).pipe(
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
            // A report that throws answers with its own error, as it always has.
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
  return answered;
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
