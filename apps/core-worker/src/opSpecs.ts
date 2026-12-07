import type {
  FilesAnimationPaletteParams,
  FilesAnimationPaletteResult,
  FilesArchivePageParams,
  FilesArchivePageResult,
  FilesBuildExportParams,
  FilesBuildExportResult,
  FilesCapabilities,
  FilesCaptureScreenshotParams,
  FilesCaptureScreenshotResult,
  FilesCardTypeDecisionParams,
  FilesCardTypeDecisionResult,
  FilesCleanupPendingUploadsParams,
  FilesCleanupPendingUploadsResult,
  FilesCompleteMultipartParams,
  FilesCreateMultipartParams,
  FilesEdgeIdentityPurgeParams,
  FilesEdgeIdentityPurgeResult,
  FilesEmbedUpsertParams,
  FilesEmbedUpsertResult,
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
  FilesLinkCategoryDecisionParams,
  FilesLinkCategoryDecisionResult,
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
  FilesRelevanceParams,
  FilesRelevanceResult,
  FilesRemoteAssetParams,
  FilesRemoteAssetResult,
  FilesRenderThumbnailParams,
  FilesSourceKeyParams,
  FilesStoredObject,
  FilesStoreOnboardingFilesParams,
  FilesStoreOnboardingFilesResult,
  FilesTextMetadataOpResult,
  FilesTextMetadataParams,
  FilesVectorDeleteParams,
  FilesVectorDeleteResult,
  FilesVectorQueryParams,
  FilesVectorQueryResult,
  FilesVectorSimilarParams,
  FilesVectorSimilarResult,
  FilesVideoFrameParams,
  FilesVideoFrameResult,
  FilesVisualStylesDecisionParams,
  FilesVisualStylesDecisionResult,
} from "@teak/files-protocol";

interface OpTypes<Params, Result> {
  /** Never set: carries the op's params and result types. */
  readonly types?: (params: Params) => Result;
}

const op = <Params, Result>(): OpTypes<Params, Result> => ({});

/**
 * Every op the Worker runs, with its params and result: the backend's, which
 * `CoreOps` (src/index.ts) serves over the `CORE` self-binding, and the ones
 * only the Worker's own workflows, queues and crons run, in process.
 */
const OP_SPECS = {
  capabilities: op<{ checkRenderer?: boolean }, FilesCapabilities>(),
  "abort-multipart": op<{ key: string; uploadId: string }, { aborted: true }>(),
  "check-link": op<FilesLinkCheckParams, FilesLinkCheckResult>(),
  "complete-multipart": op<FilesCompleteMultipartParams, FilesStoredObject>(),
  "create-multipart": op<
    FilesCreateMultipartParams,
    { key: string; uploadId: string }
  >(),
  "delete-object": op<FilesObjectKeyParams, { deleted: true }>(),
  "delete-objects": op<{ keys: string[] }, { deleted: number }>(),
  "embed-upsert": op<FilesEmbedUpsertParams, FilesEmbedUpsertResult>(),
  "extract-image-text": op<FilesSourceKeyParams, FilesImageTextResult>(),
  "finalize-image-upload": op<
    FilesFinalizeImageParams,
    FilesFinalizeImageResult
  >(),
  "finalize-upload": op<FilesFinalizeUploadParams, FilesFinalizeUploadResult>(),
  inspect: op<FilesInspectParams, FilesInspectResult>(),
  "purge-edge-identity": op<
    FilesEdgeIdentityPurgeParams,
    FilesEdgeIdentityPurgeResult
  >(),
  "score-relevance": op<FilesRelevanceParams, FilesRelevanceResult>(),
  "store-linked-pdf": op<FilesLinkedPdfParams, FilesLinkedPdfResult>(),
  "store-onboarding-files": op<
    FilesStoreOnboardingFilesParams,
    FilesStoreOnboardingFilesResult
  >(),
  "vector-delete": op<FilesVectorDeleteParams, FilesVectorDeleteResult>(),
  "vector-query": op<FilesVectorQueryParams, FilesVectorQueryResult>(),
  "vector-similar": op<FilesVectorSimilarParams, FilesVectorSimilarResult>(),

  "analyze-image": op<FilesSourceKeyParams, FilesImageAnalysisResult>(),
  "archive-page": op<FilesArchivePageParams, FilesArchivePageResult>(),
  "build-export": op<FilesBuildExportParams, FilesBuildExportResult>(),
  "capture-screenshot": op<
    FilesCaptureScreenshotParams,
    FilesCaptureScreenshotResult
  >(),
  "cleanup-stale-pending-uploads": op<
    FilesCleanupPendingUploadsParams,
    FilesCleanupPendingUploadsResult
  >(),
  "decide-card-type": op<
    FilesCardTypeDecisionParams,
    FilesCardTypeDecisionResult
  >(),
  "decide-link-category": op<
    FilesLinkCategoryDecisionParams,
    FilesLinkCategoryDecisionResult
  >(),
  "decide-visual-styles": op<
    FilesVisualStylesDecisionParams,
    FilesVisualStylesDecisionResult
  >(),
  "extract-animation-palette": op<
    FilesAnimationPaletteParams,
    FilesAnimationPaletteResult
  >(),
  "extract-article": op<FilesExtractArticleParams, FilesExtractArticleResult>(),
  "extract-import-files": op<
    FilesExtractImportFilesParams,
    FilesExtractImportFilesResult
  >(),
  "extract-video-frame": op<FilesVideoFrameParams, FilesVideoFrameResult>(),
  "fetch-link-page": op<FilesLinkPageParams, FilesLinkPageResult>(),
  "freeze-object": op<FilesObjectKeyParams, { frozen: boolean }>(),
  "generate-image-metadata": op<
    FilesImageMetadataParams,
    FilesImageMetadataOpResult
  >(),
  "generate-link-metadata": op<
    FilesTextMetadataParams,
    FilesTextMetadataOpResult
  >(),
  "generate-text-metadata": op<
    FilesTextMetadataParams,
    FilesTextMetadataOpResult
  >(),
  "head-object": op<FilesObjectKeyParams, FilesHeadObjectResult>(),
  "index-import-source": op<FilesImportIndexParams, FilesImportIndexResult>(),
  "list-objects": op<FilesListObjectsParams, FilesListObjectsResult>(),
  "ocr-pdf-pages": op<FilesPdfOcrParams, FilesPdfOcrResult>(),
  "probe-media": op<FilesSourceKeyParams, FilesMediaProbeResult>(),
  "process-audio": op<FilesProcessAudioParams, FilesProcessAudioResult>(),
  "read-import-markdown": op<
    FilesImportMarkdownParams,
    FilesImportMarkdownResult
  >(),
  "render-pdf-thumbnail": op<
    FilesRenderThumbnailParams,
    FilesPdfThumbnailResult
  >(),
  "store-remote-asset": op<FilesRemoteAssetParams, FilesRemoteAssetResult>(),
} as const;

/** Every op the Worker runs. */
export type FilesOp = keyof typeof OP_SPECS;

/** What an op is sent (for a union of ops, any one of theirs). */
export type FilesOpParams<Op extends FilesOp> = Op extends unknown
  ? (typeof OP_SPECS)[Op] extends OpTypes<infer Params, unknown>
    ? Params
    : never
  : never;

/** What an op answers with (for a union of ops, any one of theirs). */
export type FilesOpResult<Op extends FilesOp> = Op extends unknown
  ? (typeof OP_SPECS)[Op] extends OpTypes<never, infer Result>
    ? Result
    : never
  : never;

export const isFilesOp = (value: unknown): value is FilesOp =>
  typeof value === "string" && Object.hasOwn(OP_SPECS, value);
