import { assertUrlIsSafe, SsrfError } from "@teak/shared/files/ssrf";
import { Cause, Effect } from "effect";
import { errorMessage } from "../../errors";
import {
  buildErrorPreview,
  buildSuccessPreview,
  parseLinkPreview,
} from "../../linkPreview/parsing";
import { SCRAPE_ELEMENTS } from "../../linkPreview/selectors";
import type {
  LinkPreviewMediaItem,
  LinkPreviewMetadata,
  ScrapeResponse,
} from "../../linkPreview/types";
import { normalizeUrl } from "../../linkPreview/url";
import {
  type FilesLinkPageResult,
  type FilesRemoteAssetKind,
  guessImageContentType,
  isRemoteAssetPageUrl,
} from "../../protocol";
import { isBackendUnavailable } from "../backend";
import { decodeStepError, encodeStepError } from "../errors";
import {
  call,
  causeOf,
  isNonRetryable,
  StepCallFailed,
  StepFailed,
} from "../step";
import {
  type CardJob,
  cardReads,
  cardWrites,
  ensureObjectOwnership,
  fitsHeld,
  type HeldWrite,
  type LoadedCard,
  loadCard,
  objectKey,
} from "./context";
import { archiveRawMetadata } from "./rawMetadata";
import { spotifyTitle } from "./remote/spotify";
import {
  type InstagramPostMedia,
  isInstagramPostUrl,
} from "./social/instagram";
import { extractInstagramMediaFromHtml } from "./social/instagramHtml";
import {
  mapOpenGraphSocialPost,
  type SocialPostMedia,
  type SocialPostMetadata,
  socialPostMetadata,
  toSocialPostPreviewFields,
} from "./social/socialPost";
import { isXStatusUrl, xStatusMetadata } from "./social/x";

export const LINK_METADATA_RETRYABLE_PREFIX =
  "workflow:linkMetadata:retryable:";

interface LinkMetadataRetryableError {
  details?: unknown;
  message?: string;
  normalizedUrl?: string;
  type: string;
}

const retryable = (info: LinkMetadataRetryableError) =>
  Effect.fail(encodeStepError(LINK_METADATA_RETRYABLE_PREFIX, info));

const errorFields = (error: unknown): { message?: string; name?: string } => {
  if (typeof error !== "object" || error === null) {
    return {};
  }
  const { message, name } = error as { message?: unknown; name?: unknown };
  return {
    ...(typeof message === "string" ? { message } : {}),
    ...(typeof name === "string" ? { name } : {}),
  };
};

export const parseLinkMetadataRetryableError = (
  error: unknown
): LinkMetadataRetryableError | null =>
  decodeStepError(LINK_METADATA_RETRYABLE_PREFIX, causeOf(error));

export const saveFailedLinkPreview = (
  job: CardJob,
  failure: LinkMetadataRetryableError
) =>
  cardWrites(job)
    .updateCardMetadata({
      cardId: job.cardId,
      linkPreview: buildErrorPreview(failure.normalizedUrl ?? "", {
        type: failure.type || "error",
        message: failure.message,
        ...(failure.details ? { details: failure.details } : {}),
      }),
      ...(job.refresh ? { refresh: true } : {}),
      status: "failed",
    })
    .pipe(Effect.asVoid);

export interface LinkMetadataResult {
  errorType?: string;
  /** The preview's write, for the next step to make (`hold`). */
  held?: HeldWrite[];
  /** The held preview has no image left to store. */
  previewImageDone?: true;
  status: "failed" | "skipped" | "success";
}

type PersistableLinkMedia = SocialPostMedia | InstagramPostMedia;

export const gunzipBase64 = async (value: string): Promise<string> => {
  const bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  return await new Response(
    new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))
  ).text();
};

export const fetchLinkPageForCard = (job: CardJob, url: string) =>
  job.deps.filesOp({
    op: "fetch-link-page",
    params: {
      ...(job.refresh ? { fresh: true } : {}),
      selectors: SCRAPE_ELEMENTS.map(({ selector }) => selector),
      url,
    },
  });

export const REMOTE_ASSET_RETRYABLE_PREFIX =
  "workflow:linkMetadata:remoteAsset:retryable:";

const isTransientAssetMiss = (reason: string, status?: number) =>
  reason === "fetch_failed" ||
  (reason === "http_error" &&
    status !== undefined &&
    (status === 408 || status === 429 || status >= 500));

interface StoredRemoteAsset {
  contentType: string;
  height?: number;
  storageKey: string;
  updatedAt: number;
  width?: number;
}

const assetRetry = (detail: string | number) =>
  new StepFailed({ message: `${REMOTE_ASSET_RETRYABLE_PREFIX}${detail}` });

const isAssetRetry = (error: unknown) =>
  error instanceof StepFailed &&
  error.message.startsWith(REMOTE_ASSET_RETRYABLE_PREFIX);

const storeRemoteAsset = (
  job: CardJob,
  loaded: LoadedCard,
  assetUrl: string,
  {
    fallbackContentType,
    kind,
    pageUrl,
    retryTransient = false,
    role,
  }: {
    fallbackContentType?: string;
    kind: FilesRemoteAssetKind;
    pageUrl: string;
    retryTransient?: boolean;
    role: string;
  }
) => {
  const key = objectKey(job, loaded, { cardId: job.cardId, role });
  return Effect.gen(function* () {
    yield* ensureObjectOwnership(job, job.origin.vault, key);
    const outcome = yield* job.deps.filesOp({
      op: "store-remote-asset",
      params: {
        destinationKey: key,
        kind,
        url: assetUrl,
        ...(fallbackContentType ? { fallbackContentType } : {}),
        ...(isRemoteAssetPageUrl(pageUrl) ? { pageUrl } : {}),
      },
    });
    if (outcome.kind !== "ok") {
      yield* Effect.logWarning("[linkMetadata] Remote asset fetch unavailable");
      if (retryTransient) {
        return yield* assetRetry("unavailable");
      }
      return null;
    }
    if (!outcome.data.stored) {
      const { reason, status } = outcome.data;
      yield* Effect.logWarning("[linkMetadata] Remote asset skipped", {
        reason,
        status,
      });
      if (retryTransient && isTransientAssetMiss(reason, status)) {
        return yield* assetRetry(status ?? reason);
      }
      return null;
    }
    const stored: StoredRemoteAsset = {
      contentType: outcome.data.contentType,
      storageKey: key,
      updatedAt: Date.now(),
      ...(outcome.data.width && outcome.data.height
        ? { height: outcome.data.height, width: outcome.data.width }
        : {}),
    };
    return stored;
  }).pipe(
    Effect.catch((error) =>
      isNonRetryable(error) || isAssetRetry(error)
        ? Effect.fail(error)
        : Effect.logWarning("[linkMetadata] Remote asset fetch error", {
            message: errorMessage(error),
          }).pipe(
            Effect.andThen(
              retryTransient
                ? Effect.fail(assetRetry("error"))
                : Effect.succeed(null)
            )
          )
    )
  );
};

export const storeLinkPreviewImage = (
  job: CardJob,
  loaded: LoadedCard,
  imageUrl: string,
  pageUrl: string,
  { retryTransient = false }: { retryTransient?: boolean } = {}
) =>
  storeRemoteAsset(job, loaded, imageUrl, {
    fallbackContentType: guessImageContentType(imageUrl) ?? undefined,
    kind: "image",
    pageUrl,
    retryTransient,
    role: "link-preview-image",
  }).pipe(
    Effect.map((stored) =>
      stored?.width && stored.height
        ? {
            imageHeight: stored.height,
            imageStorageKey: stored.storageKey,
            imageUpdatedAt: stored.updatedAt,
            imageWidth: stored.width,
          }
        : null
    )
  );

/**
 * A second try at the preview image the metadata step couldn't store because
 * its host was busy (GitHub's image server answers 429 to a burst of saves).
 * It fails with a retryable error while the host keeps refusing, so the
 * step's retries space the attempts out; the preview itself is already saved.
 */
export const retryLinkPreviewImage = Effect.fn(
  "cardProcessing.retryLinkPreviewImage"
)(function* (job: CardJob) {
  const loaded = yield* loadCard(job);
  const preview = loaded?.card.metadata?.linkPreview;
  if (
    loaded?.card.type !== "link" ||
    preview?.status !== "success" ||
    !preview.imageUrl ||
    preview.imageStorageKey
  ) {
    return { status: "skipped" as "skipped" | "stored" };
  }
  const pageUrl = preview.finalUrl ?? preview.url ?? loaded.card.url ?? "";
  const stored = yield* storeLinkPreviewImage(
    job,
    loaded,
    preview.imageUrl,
    pageUrl,
    { retryTransient: true }
  );
  if (!stored) {
    return { status: "skipped" as "skipped" | "stored" };
  }
  yield* cardWrites(job).updateCardPreviewImage({
    cardId: job.cardId,
    imageUrl: preview.imageUrl,
    ...stored,
  });
  return { status: "stored" as "skipped" | "stored" };
});

const storeLinkPreviewMediaItem = Effect.fn(function* (
  job: CardJob,
  loaded: LoadedCard,
  media: PersistableLinkMedia,
  pageUrl: string
) {
  const storedMedia = yield* storeRemoteAsset(job, loaded, media.url, {
    fallbackContentType: media.contentType,
    kind: media.type,
    pageUrl,
    role: `link-media-${media.type}`,
  });
  if (!storedMedia) {
    return null;
  }
  let poster:
    | {
        posterContentType?: string;
        posterHeight?: number;
        posterStorageKey: string;
        posterUpdatedAt: number;
        posterWidth?: number;
      }
    | undefined;
  if (media.type === "video" && media.posterUrl) {
    const storedPoster = yield* storeRemoteAsset(job, loaded, media.posterUrl, {
      fallbackContentType: media.posterContentType,
      kind: "image",
      pageUrl,
      role: "link-media-poster",
    });
    if (storedPoster) {
      poster = {
        posterContentType: storedPoster.contentType,
        posterHeight: storedPoster.height ?? media.posterHeight,
        posterStorageKey: storedPoster.storageKey,
        posterUpdatedAt: storedPoster.updatedAt,
        posterWidth: storedPoster.width ?? media.posterWidth,
      };
    }
  }
  const item: LinkPreviewMediaItem = {
    contentType: storedMedia.contentType,
    height: media.height,
    storageKey: storedMedia.storageKey,
    type: media.type,
    updatedAt: storedMedia.updatedAt,
    width: media.width,
    ...(poster ?? {}),
  };
  return item;
});

const storeLinkPreviewMedia = (
  job: CardJob,
  loaded: LoadedCard,
  media: PersistableLinkMedia[] | undefined,
  pageUrl: string
) =>
  media?.length
    ? Effect.forEach(
        media,
        (item) => storeLinkPreviewMediaItem(job, loaded, item, pageUrl),
        { concurrency: "unbounded" }
      ).pipe(
        Effect.map((stored) => {
          const persisted = stored.filter(
            (item): item is LinkPreviewMediaItem => Boolean(item)
          );
          return persisted.length ? persisted : undefined;
        })
      )
    : Effect.succeed(undefined);

interface PageScrape {
  blocked?: true;
  html: () => Promise<string | null>;
  /** A file (a PDF, an image), not a web page: fetching again won't change it. */
  notHtml?: { contentType?: string };
  pageUrl: string;
  payload: ScrapeResponse;
}

// Text, JSON or XML can stand in for a page for a moment (a maintenance or
// rate-limit reply), so only other types are a file that stays a file.
const PASSING_REPLY_TYPE_REGEX = /^text\/|[/+](?:json|xml)$/u;

const isFileType = (contentType: string | undefined): boolean => {
  const type = contentType?.split(";")[0]?.trim().toLowerCase();
  return Boolean(type) && !PASSING_REPLY_TYPE_REGEX.test(type ?? "");
};

const scrapePage = Effect.fn(function* (job: CardJob, url: string) {
  const page: FilesLinkPageResult = yield* fetchLinkPageForCard(job, url).pipe(
    Effect.flatMap((outcome) =>
      outcome.kind === "ok"
        ? Effect.succeed(outcome.data)
        : Effect.fail(
            new StepFailed({
              message: `files_worker_${outcome.code}: ${outcome.message}`,
            })
          )
    ),
    Effect.catch((error) => {
      const message = errorMessage(error);
      return Effect.logWarning("[linkMetadata] Link page fetch unavailable", {
        message,
      }).pipe(
        Effect.andThen(
          retryable({
            details: { error: message },
            message: "Link page fetch unavailable",
            normalizedUrl: url,
            type: "scrape_error",
          })
        )
      );
    })
  );
  if (!page.fetched) {
    const scrape: PageScrape = {
      ...(page.reason === "blocked_url" ? { blocked: true as const } : {}),
      ...(page.reason === "unsupported_type" && isFileType(page.contentType)
        ? { notHtml: { contentType: page.contentType } }
        : {}),
      html: () => Promise.resolve(null),
      pageUrl: url,
      payload: {
        errors: [
          page.reason === "http_error" && page.status
            ? { code: page.status, message: `HTTP ${page.status}` }
            : {
                message: page.contentType
                  ? `${page.reason}: ${page.contentType}`
                  : page.reason,
              },
        ],
        success: false,
      },
    };
    return scrape;
  }
  const scrape: PageScrape = {
    html: () => gunzipBase64(page.htmlGzipBase64),
    pageUrl: page.pageUrl,
    payload: { result: { selectors: page.selectors }, success: true },
  };
  return scrape;
});

const RETRYABLE_CLIENT_STATUSES = new Set([408, 425, 429]);

export const isDefinitiveHttpClientError = (status: number | undefined) =>
  typeof status === "number" &&
  status >= 400 &&
  status < 500 &&
  !RETRYABLE_CLIENT_STATUSES.has(status);

const scrapeHttpStatus = (payload: ScrapeResponse): number | undefined =>
  payload.errors?.find((error) => typeof error?.code === "number")?.code;

/** `LINK_FETCH_PAUSED=true` on the Worker defers every link fetch. */
const isLinkFetchPaused = (env: { LINK_FETCH_PAUSED?: string }): boolean =>
  env.LINK_FETCH_PAUSED?.trim().toLowerCase() === "true";

/** What the link fetch reads before it starts, in one call and snapshot. */
export const readLinkFetch = (job: CardJob) =>
  cardReads(job)
    .getCardForLinkFetch({ cardId: job.cardId })
    .pipe(
      Effect.map(({ card, loaded }) => ({
        card,
        loaded: loaded as LoadedCard | null,
        paused: isLinkFetchPaused(job.env),
      }))
    );

export type LinkFetchReads = Effect.Success<ReturnType<typeof readLinkFetch>>;

/**
 * Fetches the link's preview and saves it. With `hold`, a preview that fits
 * is returned for the next step to write instead (`HeldWrite`).
 */
export const fetchLinkMetadata = Effect.fn("cardProcessing.fetchLinkMetadata")(
  function* (
    job: CardJob,
    reads?: LinkFetchReads,
    options: { hold?: boolean } = {}
  ) {
    const held: HeldWrite[] = [];
    const result = yield* fetchAndSave(job, reads, options.hold ? held : null);
    if (held.length === 0) {
      return result;
    }
    const withHeld: LinkMetadataResult = {
      ...result,
      held,
      ...(held.every(storesNoPreviewImage) ? { previewImageDone: true } : {}),
    };
    return withHeld;
  }
);

/**
 * A preview whose image is already stored, or that has none: "store link
 * preview image" would find nothing to do.
 */
const storesNoPreviewImage = (write: HeldWrite) => {
  if (write.kind !== "link_metadata") {
    return false;
  }
  const preview = write.args.linkPreview as LinkPreviewMetadata | undefined;
  return (
    preview?.status === "success" &&
    (!preview.imageUrl || Boolean(preview.imageStorageKey))
  );
};

const fetchAndSave = Effect.fn(function* (
  job: CardJob,
  reads: LinkFetchReads | undefined,
  hold: HeldWrite[] | null
) {
  const { card, paused, ...read } = reads ?? (yield* readLinkFetch(job));
  let loaded: LoadedCard | null = read.loaded;
  const owner = Effect.gen(function* () {
    loaded ??= yield* loadCard(job);
    if (!loaded) {
      return yield* new StepFailed({ message: "card_missing" });
    }
    return loaded;
  });
  // Without the card's key prefix in the reads, the full card read gives it.
  const rawOwner =
    card?.keyPrefix === undefined
      ? owner.pipe(
          Effect.map((found) => ({
            keyPrefix: found.keyPrefix,
            userId: job.origin.vault,
          }))
        )
      : Effect.succeed({ keyPrefix: card.keyPrefix, userId: job.origin.vault });
  const save = Effect.fn(function* (
    linkPreview: LinkPreviewMetadata,
    status: "completed" | "failed"
  ) {
    const write: HeldWrite = {
      args: {
        cardId: job.cardId,
        linkPreview:
          linkPreview.raw === undefined
            ? linkPreview
            : yield* archiveRawMetadata(
                job,
                yield* rawOwner,
                "linkPreview",
                linkPreview
              ),
        ...(job.refresh ? { refresh: true } : {}),
        status,
      },
      kind: "link_metadata",
    };
    if (hold && fitsHeld(write)) {
      hold.push(write);
      return;
    }
    yield* cardWrites(job).updateCardMetadata(write.args);
  });
  const fail = (
    url: string,
    errorType: string,
    message: string,
    details?: Record<string, unknown>
  ) =>
    save(
      buildErrorPreview(url, {
        type: errorType,
        message,
        ...(details ? { details } : {}),
      }),
      "failed"
    ).pipe(Effect.as<LinkMetadataResult>({ errorType, status: "failed" }));

  if (!card?.url) {
    return yield* fail(
      card?.url ?? "",
      "invalid_card",
      "Card is missing a valid URL"
    );
  }

  const classificationStatus = card.processingStatus?.classify?.status;
  const classificationPending =
    classificationStatus === "pending" ||
    classificationStatus === "in_progress";
  if (classificationPending) {
    return yield* retryable({
      message: "Waiting for classification to finish",
      normalizedUrl: card.url,
      type: "awaiting_classification",
    });
  }

  if (card.type !== "link") {
    return yield* fail(card.url, "invalid_card", "Card is not a link");
  }

  const normalizedUrl = normalizeUrl(card.url);

  if (paused) {
    return yield* fail(
      normalizedUrl,
      "fetching_paused",
      "Link fetching is paused"
    );
  }

  const failBlocked = fail(
    normalizedUrl,
    "blocked_url",
    "URL points to a disallowed destination"
  );
  const unsafe = yield* Effect.tryPromise({
    try: () => assertUrlIsSafe(normalizedUrl, job.deps.resolveDns),
    catch: (error) => error,
  }).pipe(
    Effect.as(null),
    Effect.catch((error) => {
      // A lookup that failed or came back empty says nothing about where the
      // link points, so it retries like any other network failure.
      if (
        error instanceof SsrfError &&
        error.reason === "dns_resolution_failed"
      ) {
        return retryable({
          details: { reason: error.reason },
          message: error.message,
          normalizedUrl,
          type: "network_error",
        });
      }
      if (error instanceof SsrfError) {
        return Effect.succeed("blocked" as const);
      }
      return Effect.fail(new StepCallFailed({ cause: error }));
    })
  );
  if (unsafe === "blocked") {
    return yield* failBlocked;
  }

  const saveSocialPost = Effect.fn(function* (
    post: SocialPostMetadata,
    pageUrl: string
  ) {
    const storedMedia = post.media?.length
      ? yield* storeLinkPreviewMedia(job, yield* owner, post.media, pageUrl)
      : undefined;
    yield* save(
      buildSuccessPreview(normalizedUrl, {
        ...toSocialPostPreviewFields(post),
        media: storedMedia,
      }),
      "completed"
    );
    return { status: "success" } as LinkMetadataResult;
  });

  const remoteDeps = {
    pinnedFetch: job.deps.pinnedFetch,
    resolveDns: job.deps.resolveDns,
  };
  return yield* Effect.gen(function* () {
    if (isXStatusUrl(normalizedUrl)) {
      const xStatus = yield* xStatusMetadata(normalizedUrl);
      if (xStatus) {
        return yield* saveSocialPost(xStatus, xStatus.finalUrl);
      }
    }

    const socialPost = yield* socialPostMetadata(normalizedUrl, remoteDeps);
    if (socialPost) {
      return yield* saveSocialPost(socialPost, socialPost.finalUrl);
    }

    const page = yield* scrapePage(job, normalizedUrl);
    const { pageUrl, payload } = page;
    if (page.blocked) {
      return yield* failBlocked;
    }
    if (page.notHtml) {
      return yield* fail(
        normalizedUrl,
        "unsupported_type",
        "Link is a file, not a web page",
        page.notHtml.contentType
          ? { contentType: page.notHtml.contentType }
          : undefined
      );
    }

    const staticStatus = payload.success
      ? undefined
      : scrapeHttpStatus(payload);
    if (isDefinitiveHttpClientError(staticStatus)) {
      return yield* fail(normalizedUrl, "http_error", `HTTP ${staticStatus}`, {
        status: staticStatus,
      });
    }

    if (!payload.success) {
      const scrapeError =
        payload.errors
          ?.map((error) => error?.message)
          .filter(Boolean)
          .join("; ") || "Unknown scrape error";
      return yield* retryable({
        details: { fallback: payload.errors },
        message: scrapeError,
        normalizedUrl,
        type: scrapeHttpStatus(payload) === 429 ? "rate_limit" : "scrape_error",
      });
    }

    // The page's relative links resolve against where redirects landed.
    const scraped = parseLinkPreview(pageUrl, payload.result?.selectors);
    const title = yield* spotifyTitle(normalizedUrl, scraped.title, remoteDeps);
    const parsed = title ? { ...scraped, title } : scraped;
    const openGraphPost = mapOpenGraphSocialPost(normalizedUrl, parsed);
    if (openGraphPost) {
      return yield* saveSocialPost(openGraphPost, pageUrl);
    }
    // Instagram posts embed their media in the page's relay JSON; og:image
    // stays the fallback when it is missing (a login wall).
    const html = isInstagramPostUrl(normalizedUrl)
      ? yield* call(() => page.html())
      : null;
    const extractedInstagramMedia = html
      ? extractInstagramMediaFromHtml(normalizedUrl, html)
      : undefined;
    const storedInstagramMedia = extractedInstagramMedia?.length
      ? yield* storeLinkPreviewMedia(
          job,
          yield* owner,
          extractedInstagramMedia,
          pageUrl
        )
      : undefined;
    const attachedPreviewImageUrl =
      extractedInstagramMedia?.find((item) => item.type === "image")?.url ??
      extractedInstagramMedia?.find((item) => item.type === "video")?.posterUrl;
    const hasStoredAttachedPreview = Boolean(
      storedInstagramMedia?.some(
        (item) =>
          item.type === "image" ||
          (item.type === "video" && Boolean(item.posterStorageKey))
      )
    );
    const resolvedImageUrl = attachedPreviewImageUrl ?? parsed.imageUrl;
    const parsedWithPrimary = resolvedImageUrl
      ? { ...parsed, imageUrl: resolvedImageUrl }
      : parsed;
    const shouldStorePreviewImage =
      Boolean(resolvedImageUrl) &&
      (!attachedPreviewImageUrl ||
        resolvedImageUrl !== attachedPreviewImageUrl ||
        !hasStoredAttachedPreview);
    const storedImage =
      shouldStorePreviewImage && resolvedImageUrl
        ? yield* storeLinkPreviewImage(
            job,
            yield* owner,
            resolvedImageUrl,
            pageUrl
          )
        : null;
    yield* save(
      buildSuccessPreview(normalizedUrl, {
        ...parsedWithPrimary,
        ...(storedInstagramMedia?.length
          ? { media: storedInstagramMedia }
          : {}),
        ...(storedImage ?? {}),
      }),
      "completed"
    );
    return { status: "success" } as LinkMetadataResult;
  }).pipe(
    Effect.catchCause((cause) => {
      const failure = Cause.squash(cause);
      const error = causeOf(failure);
      const { message, name } = errorFields(error);
      // A backend call that didn't reach the backend says nothing about the link.
      if (
        isBackendUnavailable(error) ||
        message?.startsWith(LINK_METADATA_RETRYABLE_PREFIX) ||
        isNonRetryable(failure)
      ) {
        return Effect.failCause(cause);
      }
      if (name === "AbortError") {
        return retryable({ message, normalizedUrl, type: "timeout" });
      }
      if (name === "TypeError" && message?.includes("fetch")) {
        return retryable({ message, normalizedUrl, type: "network_error" });
      }
      return fail(normalizedUrl, "error", message ?? "error");
    })
  );
});
