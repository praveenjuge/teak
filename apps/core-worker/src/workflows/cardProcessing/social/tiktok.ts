import { Effect, Result, Schema } from "effect";
import { sanitizeText, sanitizeUrl } from "../../../linkPreview/parsing";
import type { RemoteFetchDeps } from "../remote/common";
import type { SocialPostMetadata } from "./socialPost";
import {
  buildSocialPostText,
  formatSocialByline,
  limitSocialMedia,
  looseField,
  socialJson,
  socialPostBase,
  toIsoDate,
} from "./socialPostHelpers";

const TIKTOK_HOST_REGEX = /(^|\.)tiktok\.com$/i;
const TIKTOK_VIDEO_PATH_REGEX = /^\/@([^/]+)\/video\/(\d+)\/?$/;
const TIKTOK_OEMBED = "https://www.tiktok.com/oembed";

const TikTokOEmbed = Schema.Struct({
  author_name: looseField(Schema.String),
  author_unique_id: looseField(Schema.String),
  thumbnail_height: looseField(Schema.Number),
  thumbnail_url: looseField(Schema.String),
  thumbnail_width: looseField(Schema.Number),
  title: looseField(Schema.String),
});

export interface TikTokVideoRef {
  handle: string;
  id: string;
}

export const parseTikTokVideoUrl = (url: string): TikTokVideoRef | null => {
  const parsed = URL.parse(url);
  if (!parsed) {
    return null;
  }
  if (!TIKTOK_HOST_REGEX.test(parsed.hostname)) {
    return null;
  }
  const match = parsed.pathname.match(TIKTOK_VIDEO_PATH_REGEX);
  return match?.[1] && match[2] ? { handle: match[1], id: match[2] } : null;
};

export const isTikTokVideoUrl = (url: string): boolean =>
  parseTikTokVideoUrl(url) !== null;

/** TikTok ids carry their creation time in seconds in the top 32 bits. */
export const tikTokIdToIsoDate = (id: string): string | undefined =>
  Result.try(() => {
    const seconds = Number(BigInt(id) / BigInt(2 ** 32));
    return seconds > 0 ? toIsoDate(seconds * 1000) : undefined;
  }).pipe(Result.getOrElse(() => undefined));

export const tikTokVideo = (
  url: string,
  deps: RemoteFetchDeps
): Effect.Effect<SocialPostMetadata | null> =>
  Effect.gen(function* () {
    const ref = parseTikTokVideoUrl(url);
    if (!ref) {
      return null;
    }
    const { data } = yield* socialJson(
      TikTokOEmbed,
      `${TIKTOK_OEMBED}?url=${encodeURIComponent(url)}`,
      deps
    );
    if (!data) {
      return null;
    }
    const authorName = sanitizeText(data.author_name, 128);
    const handle = sanitizeText(data.author_unique_id ?? ref.handle, 128);
    const authorHandle = handle ? `@${handle}` : undefined;
    const publishedAt = tikTokIdToIsoDate(ref.id);
    const posterUrl = sanitizeUrl(url, data.thumbnail_url);
    const { title, description } = buildSocialPostText(
      data.title,
      formatSocialByline({
        authorName,
        authorHandle,
        publishedAt,
        siteName: "TikTok",
      })
    );
    if (!(title || posterUrl)) {
      return null;
    }

    return socialPostBase(url, {
      author: authorName ?? authorHandle,
      description,
      media: limitSocialMedia(
        posterUrl
          ? [
              {
                type: "image",
                url: posterUrl,
                width: data.thumbnail_width,
                height: data.thumbnail_height,
              },
            ]
          : []
      ),
      platform: "tiktok",
      publishedAt,
      siteName: "TikTok",
      title,
    });
  });

export const fetchTikTokVideo = (
  url: string,
  deps: RemoteFetchDeps
): Promise<SocialPostMetadata | null> =>
  Effect.runPromise(tikTokVideo(url, deps));
