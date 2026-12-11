import { Effect, Schema } from "effect";
import { sanitizeText, sanitizeUrl } from "../../../linkPreview/parsing";
import type { RemoteFetchDeps } from "../remote/common";
import type { SocialPostMedia, SocialPostMetadata } from "./socialPost";
import {
  buildSocialPostText,
  formatSocialByline,
  isDirectMp4Url,
  limitSocialMedia,
  looseField,
  socialJson,
  socialPostBase,
  toIsoDate,
} from "./socialPostHelpers";

const REDDIT_HOST_REGEX = /(^|\.)reddit\.com$/i;
const REDDIT_POST_PATH_REGEX =
  /^((?:\/r\/[^/]+)?\/comments\/[a-z0-9]+)(?:\/[^/]*)?\/?$/i;
const REDDIT_ORIGIN = "https://www.reddit.com";
/** Reddit refuses some server traffic; oEmbed answers more often. */
const REDDIT_OEMBED_STATUSES = new Set([403, 429]);

const RedditImageSource = Schema.Struct({
  height: looseField(Schema.Number),
  u: looseField(Schema.String),
  url: looseField(Schema.String),
  width: looseField(Schema.Number),
  x: looseField(Schema.Number),
  y: looseField(Schema.Number),
});

const RedditPost = Schema.Struct({
  author: looseField(Schema.String),
  created_utc: looseField(Schema.Number),
  gallery_data: looseField(
    Schema.Struct({
      items: looseField(
        Schema.Array(Schema.Struct({ media_id: looseField(Schema.String) }))
      ),
    })
  ),
  media: looseField(
    Schema.Struct({
      reddit_video: looseField(
        Schema.Struct({
          fallback_url: looseField(Schema.String),
          height: looseField(Schema.Number),
          width: looseField(Schema.Number),
        })
      ),
    })
  ),
  media_metadata: looseField(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        e: looseField(Schema.String),
        m: looseField(Schema.String),
        s: looseField(RedditImageSource),
        status: looseField(Schema.String),
      })
    )
  ),
  post_hint: looseField(Schema.String),
  preview: looseField(
    Schema.Struct({
      images: looseField(
        Schema.Array(Schema.Struct({ source: looseField(RedditImageSource) }))
      ),
    })
  ),
  removed_by_category: looseField(Schema.NullOr(Schema.String)),
  selftext: looseField(Schema.String),
  subreddit: looseField(Schema.String),
  title: looseField(Schema.String),
  url_overridden_by_dest: looseField(Schema.String),
});
type RedditPost = typeof RedditPost.Type;

/** A post's JSON: the post listing, then its comments. */
const RedditListing = Schema.Array(
  Schema.Struct({
    data: looseField(
      Schema.Struct({
        children: looseField(
          Schema.Array(Schema.Struct({ data: looseField(RedditPost) }))
        ),
      })
    ),
  })
);

const RedditOEmbed = Schema.Struct({
  author_name: looseField(Schema.String),
  title: looseField(Schema.String),
});

export const parseRedditPostPath = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    if (!REDDIT_HOST_REGEX.test(parsed.hostname)) {
      return null;
    }
    return parsed.pathname.match(REDDIT_POST_PATH_REGEX)?.[1] ?? null;
  } catch {
    return null;
  }
};

export const isRedditPostUrl = (url: string): boolean =>
  parseRedditPostPath(url) !== null;

const galleryMedia = (url: string, post: RedditPost): SocialPostMedia[] =>
  (post.gallery_data?.items ?? []).flatMap((item) => {
    const entry = item.media_id
      ? post.media_metadata?.[item.media_id]
      : undefined;
    if (entry?.status !== "valid" || entry.e !== "Image") {
      return [];
    }
    const imageUrl = sanitizeUrl(url, entry.s?.u);
    return imageUrl
      ? [
          {
            type: "image" as const,
            url: imageUrl,
            contentType: entry.m,
            width: entry.s?.x,
            height: entry.s?.y,
          },
        ]
      : [];
  });

const redditMedia = (url: string, post: RedditPost): SocialPostMedia[] => {
  const gallery = galleryMedia(url, post);
  if (gallery.length) {
    return gallery;
  }
  const preview = post.preview?.images?.[0]?.source;
  const previewUrl = sanitizeUrl(url, preview?.url);
  const video = post.media?.reddit_video;
  const videoUrl = sanitizeUrl(url, video?.fallback_url);
  if (isDirectMp4Url(videoUrl)) {
    return [
      {
        type: "video",
        url: videoUrl,
        contentType: "video/mp4",
        width: video?.width,
        height: video?.height,
        posterUrl: previewUrl,
        posterWidth: preview?.width,
        posterHeight: preview?.height,
      },
    ];
  }
  return previewUrl
    ? [
        {
          type: "image",
          url: previewUrl,
          width: preview?.width,
          height: preview?.height,
        },
      ]
    : [];
};

const redditByline = (author?: string, subreddit?: string, date?: string) =>
  formatSocialByline({
    authorHandle: author ? `u/${author}` : undefined,
    publishedAt: date,
    siteName: subreddit ? `r/${subreddit}` : "Reddit",
  });

const fromRedditJson = (url: string, post: RedditPost): SocialPostMetadata => {
  const author = sanitizeText(post.author, 64);
  const subreddit = sanitizeText(post.subreddit, 64);
  const publishedAt =
    typeof post.created_utc === "number"
      ? toIsoDate(post.created_utc * 1000)
      : undefined;
  const text = [post.title, post.selftext].filter(Boolean).join("\n\n");
  const { title, description } = buildSocialPostText(
    text,
    redditByline(author, subreddit, publishedAt)
  );
  return socialPostBase(url, {
    author: author ? `u/${author}` : undefined,
    description,
    media: limitSocialMedia(redditMedia(url, post)),
    platform: "reddit",
    publishedAt,
    siteName: "Reddit",
    title,
  });
};

const redditOEmbed = (
  url: string,
  deps: RemoteFetchDeps
): Effect.Effect<SocialPostMetadata | null> =>
  Effect.gen(function* () {
    const { data } = yield* socialJson(
      RedditOEmbed,
      `${REDDIT_ORIGIN}/oembed?url=${encodeURIComponent(url)}`,
      deps
    );
    const postTitle = sanitizeText(data?.title, 512);
    if (!postTitle) {
      return null;
    }
    const author = sanitizeText(data?.author_name, 64);
    const { title, description } = buildSocialPostText(
      postTitle,
      redditByline(author)
    );
    return socialPostBase(url, {
      author: author ? `u/${author}` : undefined,
      description,
      media: undefined,
      platform: "reddit",
      publishedAt: undefined,
      siteName: "Reddit",
      title,
    });
  });

export const redditPost = (
  url: string,
  deps: RemoteFetchDeps
): Effect.Effect<SocialPostMetadata | null> =>
  Effect.gen(function* () {
    const path = parseRedditPostPath(url);
    if (!path) {
      return null;
    }
    const { data, status } = yield* socialJson(
      RedditListing,
      `${REDDIT_ORIGIN}${path}.json?raw_json=1`,
      deps
    );
    if (!data) {
      return REDDIT_OEMBED_STATUSES.has(status)
        ? yield* redditOEmbed(url, deps)
        : null;
    }
    const post = Array.isArray(data)
      ? data[0]?.data?.children?.[0]?.data
      : undefined;
    if (!post?.title || post.removed_by_category) {
      return null;
    }
    return fromRedditJson(url, post);
  });

export const fetchRedditPost = (
  url: string,
  deps: RemoteFetchDeps
): Promise<SocialPostMetadata | null> =>
  Effect.runPromise(redditPost(url, deps));
