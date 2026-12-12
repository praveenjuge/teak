import { Effect, Result, Schema } from "effect";
import { sanitizeText, sanitizeUrl } from "../../../linkPreview/parsing";
import type { RemoteFetchDeps } from "../remote/common";
import type { SocialPostMedia, SocialPostMetadata } from "./socialPost";
import {
  buildSocialPostText,
  formatSocialByline,
  limitSocialMedia,
  looseField,
  socialJson,
  socialPostBase,
  toIsoDate,
} from "./socialPostHelpers";

const BLUESKY_HOSTS = ["bsky.app", "www.bsky.app"];
const BLUESKY_API = "https://public.api.bsky.app/xrpc";
const BLUESKY_POST_PATH_REGEX = /^\/profile\/([^/]+)\/post\/([a-z0-9]+)\/?$/i;
// Bluesky's label on a post its author keeps from signed-out viewers.
const NO_UNAUTHENTICATED_LABEL = "!no-unauthenticated";

const BlueskyLabel = Schema.Struct({ val: looseField(Schema.String) });

const AspectRatio = Schema.Struct({
  height: looseField(Schema.Number),
  width: looseField(Schema.Number),
});
const BlueskyImageView = Schema.Struct({
  alt: looseField(Schema.String),
  aspectRatio: looseField(AspectRatio),
  fullsize: looseField(Schema.String),
  thumb: looseField(Schema.String),
});

interface BlueskyEmbedView {
  readonly $type?: string;
  readonly aspectRatio?: typeof AspectRatio.Type;
  readonly images?: readonly (typeof BlueskyImageView.Type)[];
  /** A recordWithMedia embed keeps its images or video here. */
  readonly media?: BlueskyEmbedView;
  readonly thumbnail?: string;
}
const BlueskyEmbedView: Schema.Codec<BlueskyEmbedView, unknown> = Schema.Struct(
  {
    $type: looseField(Schema.String),
    aspectRatio: looseField(AspectRatio),
    images: looseField(Schema.Array(BlueskyImageView)),
    media: looseField(Schema.suspend(() => BlueskyEmbedView)),
    thumbnail: looseField(Schema.String),
  }
) as never;

const BlueskyPostView = Schema.Struct({
  author: looseField(
    Schema.Struct({
      did: looseField(Schema.String),
      displayName: looseField(Schema.String),
      handle: looseField(Schema.String),
      labels: looseField(Schema.Array(BlueskyLabel)),
    })
  ),
  embed: looseField(BlueskyEmbedView),
  labels: looseField(Schema.Array(BlueskyLabel)),
  record: looseField(
    Schema.Struct({
      createdAt: looseField(Schema.String),
      text: looseField(Schema.String),
    })
  ),
  uri: looseField(Schema.String),
});

const BlueskyThreadResponse = Schema.Struct({
  thread: looseField(
    Schema.Struct({
      $type: looseField(Schema.String),
      post: looseField(BlueskyPostView),
    })
  ),
});

const BlueskyHandle = Schema.Struct({ did: looseField(Schema.String) });

export interface BlueskyPostRef {
  actor: string;
  rkey: string;
}

export const parseBlueskyPostUrl = (url: string): BlueskyPostRef | null =>
  Result.try(() => {
    const parsed = new URL(url);
    if (!BLUESKY_HOSTS.includes(parsed.hostname.toLowerCase())) {
      return null;
    }
    const match = parsed.pathname.match(BLUESKY_POST_PATH_REGEX);
    if (!(match?.[1] && match[2])) {
      return null;
    }
    return { actor: decodeURIComponent(match[1]), rkey: match[2] };
  }).pipe(Result.getOrElse(() => null));

export const isBlueskyPostUrl = (url: string): boolean =>
  parseBlueskyPostUrl(url) !== null;

const hasLabel = (
  labels: readonly (typeof BlueskyLabel.Type)[] | undefined,
  value: string
) => Boolean(labels?.some((label) => label.val === value));

const blueskyMedia = (
  url: string,
  embed: BlueskyEmbedView | undefined
): SocialPostMedia[] => {
  if (!embed) {
    return [];
  }
  if (embed.media) {
    return blueskyMedia(url, embed.media);
  }
  if (embed.$type?.startsWith("app.bsky.embed.images")) {
    return (embed.images ?? []).flatMap((image) => {
      const imageUrl = sanitizeUrl(url, image.fullsize ?? image.thumb);
      return imageUrl
        ? [
            {
              type: "image" as const,
              url: imageUrl,
              contentType: "image/jpeg",
              width: image.aspectRatio?.width,
              height: image.aspectRatio?.height,
            },
          ]
        : [];
    });
  }
  // Bluesky video is an HLS stream; keep its thumbnail as the poster image.
  if (embed.$type?.startsWith("app.bsky.embed.video")) {
    const posterUrl = sanitizeUrl(url, embed.thumbnail);
    return posterUrl
      ? [
          {
            type: "image",
            url: posterUrl,
            contentType: "image/jpeg",
            width: embed.aspectRatio?.width,
            height: embed.aspectRatio?.height,
          },
        ]
      : [];
  }
  return [];
};

const resolveBlueskyDid = (
  actor: string,
  deps: RemoteFetchDeps
): Effect.Effect<string | null> =>
  Effect.gen(function* () {
    if (actor.startsWith("did:")) {
      return actor;
    }
    const { data } = yield* socialJson(
      BlueskyHandle,
      `${BLUESKY_API}/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(actor)}`,
      deps
    );
    return typeof data?.did === "string" && data.did.startsWith("did:")
      ? data.did
      : null;
  });

export const blueskyPost = (
  url: string,
  deps: RemoteFetchDeps
): Effect.Effect<SocialPostMetadata | null> =>
  Effect.gen(function* () {
    const ref = parseBlueskyPostUrl(url);
    if (!ref) {
      return null;
    }
    const did = yield* resolveBlueskyDid(ref.actor, deps);
    if (!did) {
      return null;
    }
    const uri = `at://${did}/app.bsky.feed.post/${ref.rkey}`;
    const { data } = yield* socialJson(
      BlueskyThreadResponse,
      `${BLUESKY_API}/app.bsky.feed.getPostThread?uri=${encodeURIComponent(uri)}&depth=0&parentHeight=0`,
      deps
    );
    const post = data?.thread?.post;
    if (!(post?.record && data?.thread?.$type?.endsWith("#threadViewPost"))) {
      return null;
    }
    if (
      hasLabel(post.author?.labels, NO_UNAUTHENTICATED_LABEL) ||
      hasLabel(post.labels, NO_UNAUTHENTICATED_LABEL)
    ) {
      return null;
    }

    const authorName = sanitizeText(post.author?.displayName, 128);
    const handle = sanitizeText(post.author?.handle, 128);
    const authorHandle = handle ? `@${handle}` : undefined;
    const publishedAt = toIsoDate(post.record.createdAt);
    const { title, description } = buildSocialPostText(
      post.record.text,
      formatSocialByline({
        authorName,
        authorHandle,
        publishedAt,
        siteName: "Bluesky",
      })
    );

    return socialPostBase(url, {
      author: authorName ?? authorHandle,
      description,
      media: limitSocialMedia(blueskyMedia(url, post.embed)),
      platform: "bluesky",
      publishedAt,
      siteName: "Bluesky",
      title,
    });
  });

export const fetchBlueskyPost = (
  url: string,
  deps: RemoteFetchDeps
): Promise<SocialPostMetadata | null> =>
  Effect.runPromise(blueskyPost(url, deps));
