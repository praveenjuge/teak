import { describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  jsonResponse,
  socialFetch,
  socialFixture,
} from "../../../test/socialFetch";
import { blueskyPost, isBlueskyPostUrl, parseBlueskyPostUrl } from "./bluesky";

const POST_URL = "https://bsky.app/profile/bsky.app/post/3l6oveex3ii2l";
const DID = "did:plc:z72i7hdynmk6r22z27h6tvur";
const RESOLVE =
  "https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle";
const THREAD = "https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread";

const appView = (thread: unknown, did = DID) =>
  socialFetch((url) => {
    if (url.startsWith(RESOLVE)) {
      return jsonResponse({ did });
    }
    if (url.startsWith(THREAD)) {
      return jsonResponse(thread);
    }
  });

describe("parseBlueskyPostUrl", () => {
  test.each([
    [POST_URL, { actor: "bsky.app", rkey: "3l6oveex3ii2l" }],
    [
      "https://bsky.app/profile/did:plc:abc/post/3kabc/",
      { actor: "did:plc:abc", rkey: "3kabc" },
    ],
  ])("reads %s", (url: string, ref: unknown) => {
    expect<unknown>(parseBlueskyPostUrl(url)).toEqual(ref);
  });

  test.each([
    "https://bsky.app/profile/bsky.app",
    "https://bsky.app/profile/bsky.app/post/abc/liked-by",
    "https://example.com/profile/bsky.app/post/3kabc",
  ])("ignores %s", (url: string) => {
    expect(isBlueskyPostUrl(url)).toBe(false);
  });
});

describe("fetchBlueskyPost", () => {
  it.live("reads the text, author, date and full-size images", () =>
    Effect.gen(function* () {
      const { deps } = appView(socialFixture("bluesky-images.json"));

      const post = yield* blueskyPost(POST_URL, deps);

      expect(post).toMatchObject({
        title: "Four photos from the launch party 🎉",
        description: "Bluesky (@bsky.app) on Bluesky · October 15, 2024",
        author: "Bluesky",
        publishedAt: "2024-10-15T17:30:00.000Z",
        siteName: "Bluesky",
        platform: "bluesky",
        categoryHint: "social_post",
        finalUrl: POST_URL,
      });
      expect(post?.media?.map((item) => item.url)).toEqual([
        "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:z72/a@jpeg",
        "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:z72/b@jpeg",
        "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:z72/c@jpeg",
        "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:z72/d@jpeg",
      ]);
      expect(post?.media?.[0]).toMatchObject({ width: 2000, height: 1500 });
    })
  );

  it.live("keeps only the thumbnail of a video in a quote post", () =>
    Effect.gen(function* () {
      const { deps } = appView(socialFixture("bluesky-video-quote.json"));

      const post = yield* blueskyPost(
        "https://bsky.app/profile/alice.example.com/post/3kvideo",
        deps
      );

      expect(post?.title).toBe("Quoting with a clip");
      expect(post?.media).toEqual([
        {
          type: "image",
          url: "https://video.bsky.app/watch/did%3Aplc%3Aabc/bafkvideo/thumbnail.jpg",
          contentType: "image/jpeg",
          width: 1080,
          height: 1920,
        },
      ]);
    })
  );

  it.live(
    "returns null for a post its author keeps from logged-out viewers",
    () =>
      Effect.gen(function* () {
        const thread = socialFixture("bluesky-images.json");
        thread.thread.post.author.labels = [{ val: "!no-unauthenticated" }];
        const { deps } = appView(thread);

        expect(yield* blueskyPost(POST_URL, deps)).toBeNull();
      })
  );
});
