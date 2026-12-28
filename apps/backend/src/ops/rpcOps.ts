import type {
  FilesRelevanceParams,
  FilesRelevanceResult,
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
import { FILES_UPLOAD_MAX_BYTES } from "@teak/shared/files/storage";
import { Effect } from "effect";
import { provideAi } from "../ai/aiEffect";
import { scoreRelevance } from "../ai/decisions";
import {
  embedUpsert,
  parseEmbedUpsertParams,
  parseVectorIdsParams,
  parseVectorQueryParams,
  parseVectorSimilarParams,
  vectorDelete,
  vectorQuery,
  vectorSimilar,
} from "../ai/vectors";
import { finalizeImage } from "../images/finalizeImage";
import { extractImageText } from "../images/imageMetadata";
import { checkLinkOp } from "./linkCheck";
import { linkedPdf, parseLinkedPdfParams } from "../media/linkedPdf";
import { pdfText } from "../media/mediaJobs";
import { rendererHealth } from "../media/rendererClient";
import { InvalidOpInput } from "./opFailure";
import {
  objectKeyParam,
  optionalString,
  type RawOpParams,
  requiredString,
  sameUserKeys,
} from "./opParams";
import type {
  FilesCapabilities,
  FilesCompleteMultipartParams,
  FilesCreateMultipartParams,
  FilesFinalizeImageParams,
  FilesFinalizeImageResult,
  FilesFinalizeUploadParams,
  FilesFinalizeUploadResult,
  FilesImageTextResult,
  FilesInspectParams,
  FilesInspectResult,
  FilesLinkCheckParams,
  FilesLinkCheckResult,
  FilesLinkedPdfParams,
  FilesLinkedPdfResult,
  FilesObjectKeyParams,
  FilesSourceKeyParams,
  FilesStoredObject,
  FilesStoreOnboardingFilesParams,
  FilesStoreOnboardingFilesResult,
} from "../protocol";
import { DISPATCH_ITEM_TYPES, isFilesInspectMode } from "../protocol";
import { type InspectRequest, inspection } from "../storage/inspect";
import {
  abortMultipart,
  completeMultipart,
  createMultipart,
  deleteObject,
  deleteObjects,
  finalizeUpload,
} from "../storage/objectOps";
import {
  parseStoreOnboardingFilesParams,
  storeOnboardingFiles,
} from "../storage/onboardingFiles";

import { type OpHandler, op } from "./op";

const MAX_INSPECT_BYTES = 64 * 1024 * 1024;

const inspectRequestFor = (
  params: RawOpParams,
  mode: Exclude<FilesInspectParams["mode"], "pdf">,
  maxBytes: number
): InspectRequest => {
  if (mode === "office" || mode === "zip") {
    const formatId = optionalString(params, "formatId") ?? "";
    return { formatId, maxBytes, mode };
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
      env,
      yield* requiredString(params, "sourceKey"),
      inspectRequestFor(params, mode, maxBytes)
    );
  });

/**
 * The ops the backend calls over the `CORE` binding. Each one here becomes a
 * method of the `CoreOps` entrypoint (src/ops/entrypoint.ts), named in
 * camelCase: "embed-upsert" is `env.CORE.embedUpsert(params)`.
 */
export const RPC_OPS = {
  capabilities: op<{ checkRenderer?: boolean }, FilesCapabilities>(
    (params, { env }) =>
      Effect.gen(function* () {
        return {
          dispatchItems: DISPATCH_ITEM_TYPES,
          importModes: FILES_IMPORT_MODES,
          crons: ["sweep-stale-pending-uploads"],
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
} as const;
