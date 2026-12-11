import { isValidObjectKey } from "@teak/shared/files/storage";
import { Effect } from "effect";
import {
  FETCHER_HEADERS,
  FETCHER_PATH,
  type FetcherRequest,
} from "../../fetcher/src/protocol";
import { InvalidOpInput, runOpEffect } from "../opFailure";
import {
  FILES_REMOTE_ASSET_MAX_BYTES,
  FILES_REMOTE_ASSET_MAX_URL_LENGTH,
  type FilesRemoteAssetParams,
  type FilesRemoteAssetResult,
  isRemoteAssetContentTypeAllowed,
  isRemoteAssetPageUrl,
  isRemoteAssetSkipReason,
} from "../protocol";
import {
  type ContainerError,
  containerStep,
  RendererUnavailable,
  withFixedLength,
} from "./containerPool";
import { fetcherPost, type LinkFetcherEnv } from "./linkFetcher";
import { MediaStoreFailed } from "./mediaJobs";

export interface RemoteAssetEnv extends LinkFetcherEnv {
  BUCKET: R2Bucket;
}

const MAX_CONTENT_TYPE_LENGTH = 255;

export const parseRemoteAssetParams = (
  params: Record<string, unknown>
): FilesRemoteAssetParams => {
  const { destinationKey, fallbackContentType, kind, pageUrl, url } = params;
  if (
    (kind !== "image" && kind !== "video") ||
    typeof url !== "string" ||
    !url ||
    url.length > FILES_REMOTE_ASSET_MAX_URL_LENGTH ||
    typeof destinationKey !== "string" ||
    !isValidObjectKey(destinationKey) ||
    (fallbackContentType !== undefined &&
      (typeof fallbackContentType !== "string" ||
        fallbackContentType.length > MAX_CONTENT_TYPE_LENGTH)) ||
    !(pageUrl === undefined || isRemoteAssetPageUrl(pageUrl))
  ) {
    throw new InvalidOpInput("invalid_remote_asset_params");
  }
  return {
    destinationKey,
    kind,
    url,
    ...(fallbackContentType ? { fallbackContentType } : {}),
    ...(pageUrl ? { pageUrl } : {}),
  };
};

const positiveDimension = (value: string | null): number | undefined => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const readSkip = async (
  response: Response
): Promise<FilesRemoteAssetResult> => {
  const body = (await response.json().catch(() => null)) as {
    reason?: unknown;
    status?: unknown;
  } | null;
  const reason = isRemoteAssetSkipReason(body?.reason)
    ? body?.reason
    : "fetch_failed";
  return {
    reason,
    stored: false,
    ...(typeof body?.status === "number" ? { status: body.status } : {}),
  };
};

/** Cancels a response body that won't be read, ignoring its errors. */
const discard = (response: Response): Effect.Effect<void> =>
  Effect.promise(
    async () => await response.body?.cancel().catch(() => undefined)
  );

/**
 * An image or video fetched by the link fetcher and stored in R2. A skip the
 * fetcher reports answers `stored: false`; a fetcher that didn't answer or
 * sent the wrong thing fails with RENDERER_UNAVAILABLE, and a failed write
 * with MediaStoreFailed.
 */
export const remoteAsset = (
  env: RemoteAssetEnv,
  params: FilesRemoteAssetParams,
  random: () => number = Math.random
): Effect.Effect<FilesRemoteAssetResult, ContainerError | MediaStoreFailed> =>
  Effect.gen(function* () {
    const request: FetcherRequest = {
      kind: params.kind,
      url: params.url,
      ...(params.fallbackContentType
        ? { fallbackContentType: params.fallbackContentType }
        : {}),
      ...(params.pageUrl ? { pageUrl: params.pageUrl } : {}),
    };
    const response = yield* fetcherPost(env, FETCHER_PATH, request, random);
    if (response.status === 422) {
      return yield* containerStep(() => readSkip(response));
    }
    if (!response.ok) {
      yield* discard(response);
      return yield* new RendererUnavailable(
        `fetcher_status_${response.status}`
      );
    }
    const contentType = response.headers.get(FETCHER_HEADERS.contentType);
    if (
      !(
        contentType && isRemoteAssetContentTypeAllowed(params.kind, contentType)
      )
    ) {
      yield* discard(response);
      return yield* new RendererUnavailable("fetcher_bad_response");
    }
    const length = Number(response.headers.get("content-length"));
    const width = positiveDimension(
      response.headers.get(FETCHER_HEADERS.width)
    );
    const height = positiveDimension(
      response.headers.get(FETCHER_HEADERS.height)
    );
    const { body } = response;
    if (
      !(
        body &&
        Number.isSafeInteger(length) &&
        length > 0 &&
        length <= FILES_REMOTE_ASSET_MAX_BYTES[params.kind]
      ) ||
      (params.kind === "image" && !(width && height))
    ) {
      yield* discard(response);
      return yield* new RendererUnavailable("fetcher_bad_response");
    }
    yield* Effect.tryPromise({
      try: () =>
        env.BUCKET.put(params.destinationKey, withFixedLength(body, length), {
          httpMetadata: { contentType },
        }),
      catch: (cause) =>
        new MediaStoreFailed({ cause, key: params.destinationKey }),
    });
    return {
      contentType,
      size: length,
      stored: true,
      ...(width && height ? { height, width } : {}),
    };
  });

/** `remoteAsset` for async code, throwing what it threw before. */
export const storeRemoteAsset = (
  env: RemoteAssetEnv,
  params: FilesRemoteAssetParams,
  random: () => number = Math.random
): Promise<FilesRemoteAssetResult> =>
  runOpEffect(remoteAsset(env, params, random));
