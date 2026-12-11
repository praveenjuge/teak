import { Data, Duration, Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { throughHostCircuit } from "../../../http/hostBreaker";
import { vendorHttpClientLayer } from "../../../http/safeHttpClient";
import { sanitizeText, sanitizeUrl } from "../../../linkPreview/parsing";
import { decodeHtmlEntities } from "../../../protocol";
import { runObserved } from "../../../services/observability";
import type { SocialPostMedia, SocialPostMetadata } from "./socialPost";
import { looseField } from "./socialPostHelpers";

export const X_HOSTNAMES = ["x.com", "twitter.com"] as const;
const X_OEMBED_ENDPOINTS = [
  "https://publish.x.com/oembed",
  "https://publish.twitter.com/oembed",
] as const;
const X_STATUS_PATH_REGEX = /\/status\/(\d+)(?:[/?#]|$)/i;
// Each X lookup gives up after this, so a hung endpoint falls back to the
// other lookup or the page itself instead of holding the step to its timeout.
export const X_FETCH_TIMEOUT_MS = 10_000;

const XOEmbedResponse = Schema.Struct({
  author_name: looseField(Schema.String),
  author_url: looseField(Schema.String),
  html: looseField(Schema.String),
  url: looseField(Schema.String),
});
type XOEmbedResponse = typeof XOEmbedResponse.Type;

const XSyndicationMediaVariant = Schema.Struct({
  bitrate: looseField(Schema.Number),
  content_type: looseField(Schema.String),
  url: looseField(Schema.String),
});
type XSyndicationMediaVariant = typeof XSyndicationMediaVariant.Type;

const XSyndicationMediaDetail = Schema.Struct({
  expanded_url: looseField(Schema.String),
  media_url_https: looseField(Schema.String),
  original_info: looseField(
    Schema.Struct({
      height: looseField(Schema.Number),
      width: looseField(Schema.Number),
    })
  ),
  type: looseField(Schema.Literals(["photo", "video", "animated_gif"])),
  video_info: looseField(
    Schema.Struct({
      variants: looseField(Schema.Array(XSyndicationMediaVariant)),
    })
  ),
});

const XSyndicationResponse = Schema.Struct({
  created_at: looseField(Schema.String),
  id_str: looseField(Schema.String),
  mediaDetails: looseField(Schema.Array(XSyndicationMediaDetail)),
  text: looseField(Schema.String),
  user: looseField(
    Schema.Struct({
      name: looseField(Schema.String),
      screen_name: looseField(Schema.String),
    })
  ),
});
type XSyndicationResponse = typeof XSyndicationResponse.Type;

export const isXHostname = (hostname: string): boolean =>
  X_HOSTNAMES.some(
    (candidate) => hostname === candidate || hostname.endsWith(`.${candidate}`)
  );

export const extractXStatusId = (url: string): string | undefined => {
  try {
    const parsedUrl = new URL(url);
    if (!isXHostname(parsedUrl.hostname)) {
      return undefined;
    }
    const pathname = parsedUrl.pathname;
    return pathname.match(X_STATUS_PATH_REGEX)?.[1];
  } catch {
    return undefined;
  }
};

export const isXStatusUrl = (url: string): boolean =>
  Boolean(extractXStatusId(url));

// Tags go before entities are decoded: a tweet's own "a &lt; b &gt; c"
// would otherwise read as a tag and lose its text.
const stripHtml = (value: string): string =>
  decodeHtmlEntities(
    value.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ")
  );

const stripTrailingTcoLinks = (value: string | undefined): string | undefined =>
  value?.replace(/\s+https:\/\/t\.co\/[a-zA-Z0-9]+$/g, "").trim() || undefined;

const extractTweetText = (html: string | undefined): string | undefined => {
  if (!html) {
    return undefined;
  }

  const paragraphMatch = html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
  const rawText = paragraphMatch?.[1];
  if (!rawText) {
    return undefined;
  }

  return sanitizeText(stripTrailingTcoLinks(stripHtml(rawText)), 512);
};

const extractPublishedAt = (html: string | undefined): string | undefined => {
  if (!html) {
    return undefined;
  }

  const anchors = [...html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)];
  const anchorText = anchors[anchors.length - 1]?.[1];
  return sanitizeText(anchorText ? stripHtml(anchorText) : undefined, 128);
};

const extractAuthorHandle = (
  authorUrl: string | undefined
): string | undefined => {
  if (!authorUrl) {
    return undefined;
  }

  try {
    const pathname = new URL(authorUrl).pathname.replace(/^\/+|\/+$/g, "");
    return sanitizeText(pathname || undefined, 64);
  } catch {
    return undefined;
  }
};

const formatPublishedAt = (value: string | undefined): string | undefined => {
  if (!value) {
    return undefined;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return sanitizeText(value, 128);
  }

  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
};

const buildDescription = ({
  authorName,
  authorHandle,
  publishedAt,
}: {
  authorName?: string;
  authorHandle?: string;
  publishedAt?: string;
}): string | undefined => {
  let authorLabel = authorName;
  if (authorHandle) {
    authorLabel =
      authorName && authorName !== authorHandle
        ? `${authorName} (@${authorHandle})`
        : `@${authorHandle}`;
  }

  if (!(authorLabel || publishedAt)) {
    return undefined;
  }

  return sanitizeText(
    [authorLabel ? `${authorLabel} on X` : "Post on X", publishedAt]
      .filter(Boolean)
      .join(" · "),
    256
  );
};

class XLookupFailed extends Data.TaggedError("XLookupFailed")<{
  cause: unknown;
}> {}

/**
 * JSON from X's public endpoints, decoded with `schema`; null when X turned
 * the request away. Each lookup gives up after `X_FETCH_TIMEOUT_MS`.
 */
const xJsonBody = (url: string): Effect.Effect<unknown, XLookupFailed> =>
  Effect.gen(function* () {
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
    const response = yield* client.get(url, {
      headers: { accept: "application/json" },
    });
    if (response.status < 200 || response.status >= 300) {
      return null;
    }
    return yield* response.json;
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: Duration.millis(X_FETCH_TIMEOUT_MS),
      orElse: () => Effect.fail("timed out"),
    }),
    Effect.mapError((cause) => new XLookupFailed({ cause })),
    Effect.provide(vendorHttpClientLayer),
    // No answer, or no answer in time, counts against X's host.
    throughHostCircuit(
      url,
      () => true,
      (cause) => new XLookupFailed({ cause })
    )
  );

/**
 * JSON from X's public endpoints, decoded with `schema`; null when X turned
 * the request away. Each lookup gives up after `X_FETCH_TIMEOUT_MS`.
 */
const xJson = <S extends Schema.Decoder<unknown>>(
  schema: S,
  url: string
): Effect.Effect<S["Type"] | null, XLookupFailed, S["DecodingServices"]> =>
  xJsonBody(url).pipe(
    Effect.flatMap((body) =>
      body === null
        ? Effect.succeed(null)
        : Schema.decodeUnknownEffect(schema)(body).pipe(
            Effect.mapError((cause) => new XLookupFailed({ cause }))
          )
    )
  );

const isValidXOEmbed = (
  payload: XOEmbedResponse | null
): payload is XOEmbedResponse =>
  Boolean(payload && (payload.html || payload.url || payload.author_url));

const isValidXSyndication = (
  payload: XSyndicationResponse | null
): payload is XSyndicationResponse => Boolean(payload?.id_str);

const xOEmbed = (url: string): Effect.Effect<XOEmbedResponse | null> =>
  Effect.gen(function* () {
    for (const endpoint of X_OEMBED_ENDPOINTS) {
      const payload = yield* xJson(
        XOEmbedResponse,
        `${endpoint}?omit_script=true&url=${encodeURIComponent(url)}`
      ).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            `[linkMetadata] Failed X oEmbed fetch via ${endpoint}`,
            error.cause
          ).pipe(Effect.as(null))
        )
      );
      if (isValidXOEmbed(payload)) {
        return payload;
      }
    }
    return null;
  });

const buildXMediaFromSyndication = (
  normalizedUrl: string,
  payload: XSyndicationResponse | null
): SocialPostMedia[] | undefined => {
  if (!payload?.mediaDetails?.length) {
    return undefined;
  }

  const media: SocialPostMedia[] = [];

  for (const item of payload.mediaDetails) {
    const width =
      typeof item.original_info?.width === "number"
        ? item.original_info.width
        : undefined;
    const height =
      typeof item.original_info?.height === "number"
        ? item.original_info.height
        : undefined;

    if (item.type === "photo") {
      const imageUrl = sanitizeUrl(normalizedUrl, item.media_url_https);
      if (imageUrl) {
        media.push({
          type: "image",
          url: imageUrl,
          contentType: "image/jpeg",
          width,
          height,
        });
      }
      continue;
    }

    if (item.type === "video" || item.type === "animated_gif") {
      const variants = item.video_info?.variants ?? [];
      const mp4Variants = variants
        .filter(
          (
            variant
          ): variant is XSyndicationMediaVariant & {
            content_type: string;
            url: string;
          } =>
            variant.content_type === "video/mp4" &&
            typeof variant.url === "string"
        )
        .sort((left, right) => (left.bitrate ?? 0) - (right.bitrate ?? 0));
      const mp4Variant = mp4Variants[mp4Variants.length - 1];

      const videoUrl = sanitizeUrl(normalizedUrl, mp4Variant?.url);
      if (!videoUrl) {
        continue;
      }

      const posterUrl = sanitizeUrl(normalizedUrl, item.media_url_https);

      media.push({
        type: "video",
        url: videoUrl,
        contentType: mp4Variant?.content_type,
        width,
        height,
        posterUrl: posterUrl ?? undefined,
        posterContentType: posterUrl ? "image/jpeg" : undefined,
        posterWidth: width,
        posterHeight: height,
      });
    }
  }

  return media.length ? media : undefined;
};

const xSyndication = (
  statusId: string
): Effect.Effect<XSyndicationResponse | null> =>
  xJson(
    XSyndicationResponse,
    `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(statusId)}&token=token`
  ).pipe(
    Effect.map((payload) => (isValidXSyndication(payload) ? payload : null)),
    Effect.catch((error) =>
      Effect.logWarning(
        "[linkMetadata] Failed X syndication fetch",
        error.cause
      ).pipe(Effect.as(null))
    )
  );

export const xStatusMetadata = (
  normalizedUrl: string
): Effect.Effect<SocialPostMetadata | null> =>
  Effect.suspend(() => {
    const statusId = extractXStatusId(normalizedUrl);
    if (!statusId) {
      return Effect.succeed(null);
    }
    return Effect.all(
      [xOEmbed(normalizedUrl), xSyndication(statusId)] as const,
      { concurrency: "unbounded" }
    ).pipe(
      Effect.map(([oEmbedPayload, syndicationPayload]) =>
        xMetadataFrom(normalizedUrl, oEmbedPayload, syndicationPayload)
      )
    );
  });

export const fetchXStatusMetadata = (
  normalizedUrl: string
): Promise<SocialPostMetadata | null> =>
  runObserved(xStatusMetadata(normalizedUrl));

const xMetadataFrom = (
  normalizedUrl: string,
  oEmbedPayload: XOEmbedResponse | null,
  syndicationPayload: XSyndicationResponse | null
): SocialPostMetadata | null => {
  if (!(oEmbedPayload || syndicationPayload)) {
    return null;
  }

  const authorName = sanitizeText(
    oEmbedPayload?.author_name ?? syndicationPayload?.user?.name,
    128
  );
  const authorUrl =
    sanitizeUrl(normalizedUrl, oEmbedPayload?.author_url) ??
    (syndicationPayload?.user?.screen_name
      ? `https://x.com/${syndicationPayload.user.screen_name}`
      : undefined);
  const authorHandle = extractAuthorHandle(
    sanitizeUrl(normalizedUrl, authorUrl)
  );
  const publishedAt =
    extractPublishedAt(oEmbedPayload?.html) ??
    formatPublishedAt(syndicationPayload?.created_at);
  const title =
    extractTweetText(oEmbedPayload?.html) ??
    sanitizeText(stripTrailingTcoLinks(syndicationPayload?.text), 512);
  const resolvedUrl =
    sanitizeUrl(normalizedUrl, oEmbedPayload?.url) ?? normalizedUrl;

  return {
    title,
    description: buildDescription({
      authorName,
      authorHandle,
      publishedAt,
    }),
    author: authorName ?? authorHandle,
    imageUrl: undefined,
    faviconUrl: undefined,
    media: buildXMediaFromSyndication(normalizedUrl, syndicationPayload),
    siteName: "X",
    publisher: "X",
    publishedAt,
    canonicalUrl: resolvedUrl,
    finalUrl: resolvedUrl,
    raw: undefined,
  };
};
