import { Cause, Effect } from "effect";
import { errorMessage } from "../../../errors";
import type { LinkPreviewMetadata } from "../../../linkPreview/types";
import type { FilesScrapeSelectorResult } from "../../../protocol";
import { runObserved } from "../../../services/observability";
import type { RemoteFetchDeps } from "../remote/common";
import { blueskyPost, isBlueskyPostUrl } from "./bluesky";
import { mapLinkedInOpenGraph } from "./linkedin";
import { isMastodonStatusUrl, mastodonStatus } from "./mastodon";
import { isRedditPostUrl, redditPost } from "./reddit";
import { mapSubstackNoteOpenGraph } from "./substackNotes";
import { mapThreadsOpenGraph } from "./threads";
import { isTikTokVideoUrl, tikTokVideo } from "./tiktok";

export type SocialPlatform =
  | "bluesky"
  | "linkedin"
  | "mastodon"
  | "reddit"
  | "substack_notes"
  | "threads"
  | "tiktok"
  | "x";

export interface SocialPostMedia {
  contentType?: string;
  height?: number;
  posterContentType?: string;
  posterHeight?: number;
  posterUrl?: string;
  posterWidth?: number;
  type: "image" | "video";
  url: string;
  width?: number;
}

export interface SocialPostMetadata {
  author: string | undefined;
  canonicalUrl: string | undefined;
  categoryHint?: "social_post";
  description: string | undefined;
  faviconUrl: string | undefined;
  finalUrl: string;
  imageUrl: string | undefined;
  media: SocialPostMedia[] | undefined;
  platform?: SocialPlatform;
  publishedAt: string | undefined;
  publisher: string | undefined;
  raw: FilesScrapeSelectorResult[] | undefined;
  siteName: string | undefined;
  title: string | undefined;
}

export type ParsedLinkPreview = Partial<
  Pick<
    LinkPreviewMetadata,
    | "author"
    | "canonicalUrl"
    | "description"
    | "faviconUrl"
    | "finalUrl"
    | "imageUrl"
    | "publishedAt"
    | "publisher"
    | "raw"
    | "siteName"
    | "title"
  >
>;

/** The post a social link points at, from its site's API; null when none. */
export const socialPostMetadata = (
  url: string,
  deps: RemoteFetchDeps
): Effect.Effect<SocialPostMetadata | null> =>
  Effect.suspend((): Effect.Effect<SocialPostMetadata | null> => {
    if (isBlueskyPostUrl(url)) {
      return blueskyPost(url, deps);
    }
    if (isRedditPostUrl(url)) {
      return redditPost(url, deps);
    }
    if (isTikTokVideoUrl(url)) {
      return tikTokVideo(url, deps);
    }
    if (isMastodonStatusUrl(url)) {
      return mastodonStatus(url, deps);
    }
    return Effect.succeed(null);
  }).pipe(
    // A reader's bug must not fail the card: log it and fall back to the page.
    Effect.catchCause((cause) =>
      Effect.logWarning("[linkMetadata] Social post lookup failed", {
        message: errorMessage(Cause.squash(cause)),
      }).pipe(Effect.as(null))
    )
  );

export const fetchSocialPostMetadata = (
  url: string,
  deps: RemoteFetchDeps
): Promise<SocialPostMetadata | null> =>
  runObserved(socialPostMetadata(url, deps));

export const mapOpenGraphSocialPost = (
  url: string,
  parsed: ParsedLinkPreview
): SocialPostMetadata | null =>
  mapThreadsOpenGraph(url, parsed) ??
  mapLinkedInOpenGraph(url, parsed) ??
  mapSubstackNoteOpenGraph(url, parsed);

export const toSocialPostPreviewFields = ({
  platform: _platform,
  media: _media,
  ...fields
}: SocialPostMetadata) => fields;
