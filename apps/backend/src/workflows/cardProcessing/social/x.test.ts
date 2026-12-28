import { afterEach, describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import {
  extractXStatusId,
  isXHostname,
  X_FETCH_TIMEOUT_MS,
  xStatusMetadata,
} from "./x";

const originalFetch = globalThis.fetch;
const requested: string[] = [];

// Answers each request by its host: a JSON body, or a fetch that never ends.
const answerByHost = (answers: Record<string, unknown>) => {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requested.push(url.hostname);
    const body = answers[url.hostname];
    if (body === "hang") {
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(signal.reason);
        }
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    }
    return Promise.resolve(
      body === undefined
        ? new Response("missing", { status: 404 })
        : Response.json(body)
    );
  }) as typeof fetch;
};

afterEach(() => {
  globalThis.fetch = originalFetch;
  requested.length = 0;
});

const tweetHtml = (text: string, byline: string, url: string, date: string) =>
  `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">${text}</p>&mdash; ${byline} <a href="${url}">${date}</a></blockquote>`;

describe("X status URLs", () => {
  test.each([
    ["x.com", true],
    ["mobile.twitter.com", true],
    ["x.com.example.com", false],
    ["nottwitter.com", false],
  ])("%s is X: %p", (hostname, expected) => {
    expect(isXHostname(hostname)).toBe(expected);
  });

  test.each([
    ["https://x.com/teak/status/123", "123"],
    ["https://twitter.com/i/web/status/456", "456"],
    ["https://x.com/i/status/789?ref=home", "789"],
    ["https://x.com/teak", undefined],
    ["https://example.com/status/123", undefined],
  ])("%s has status id %p", (url, id) => {
    expect(extractXStatusId(url)).toBe(id);
  });
});

describe("fetchXStatusMetadata", () => {
  it.live("maps oEmbed data into link preview metadata", () =>
    Effect.gen(function* () {
      answerByHost({
        "cdn.syndication.twimg.com": {
          id_str: "20",
          text: "just setting up my twttr",
          user: { name: "jack", screen_name: "jack" },
        },
        "publish.x.com": {
          author_name: "jack",
          author_url: "https://x.com/jack",
          html: tweetHtml(
            "just setting up my twttr",
            "jack (@jack)",
            "https://x.com/jack/status/20",
            "March 21, 2006"
          ),
          url: "https://x.com/jack/status/20",
        },
      });

      expect(
        yield* xStatusMetadata("https://x.com/jack/status/20")
      ).toMatchObject({
        author: "jack",
        canonicalUrl: "https://x.com/jack/status/20",
        description: "@jack on X · March 21, 2006",
        publishedAt: "March 21, 2006",
        siteName: "X",
        title: "just setting up my twttr",
      });
    })
  );

  it.live("extracts attached media from X syndication payload", () =>
    Effect.gen(function* () {
      answerByHost({
        "cdn.syndication.twimg.com": {
          id_str: "123",
          mediaDetails: [
            {
              media_url_https: "https://pbs.twimg.com/media/one.jpg",
              original_info: { height: 900, width: 1200 },
              type: "photo",
            },
            {
              media_url_https: "https://pbs.twimg.com/media/poster.jpg",
              original_info: { height: 720, width: 1280 },
              type: "video",
              video_info: {
                variants: [
                  {
                    bitrate: 832_000,
                    content_type: "video/mp4",
                    url: "https://video.twimg.com/vid/640x360/video.mp4",
                  },
                  {
                    bitrate: 2_176_000,
                    content_type: "video/mp4",
                    url: "https://video.twimg.com/vid/1280x720/video.mp4",
                  },
                ],
              },
            },
          ],
          user: { name: "Teak", screen_name: "teak" },
        },
        "publish.x.com": {
          author_name: "Teak",
          author_url: "https://x.com/teak",
          html: tweetHtml(
            "Collect ideas faster",
            "Teak (@teak)",
            "https://x.com/teak/status/123",
            "March 8, 2026"
          ),
          url: "https://x.com/teak/status/123",
        },
      });

      const result = yield* xStatusMetadata("https://x.com/teak/status/123");

      expect(result?.media).toEqual([
        {
          contentType: "image/jpeg",
          height: 900,
          type: "image",
          url: "https://pbs.twimg.com/media/one.jpg",
          width: 1200,
        },
        {
          contentType: "video/mp4",
          height: 720,
          posterContentType: "image/jpeg",
          posterHeight: 720,
          posterUrl: "https://pbs.twimg.com/media/poster.jpg",
          posterWidth: 1280,
          type: "video",
          url: "https://video.twimg.com/vid/1280x720/video.mp4",
          width: 1280,
        },
      ]);
    })
  );

  it.live("keeps a tweet's literal angle brackets", () =>
    Effect.gen(function* () {
      answerByHost({
        "publish.x.com": {
          author_url: "https://x.com/dev",
          html: tweetHtml(
            "if a &lt; b and c &gt; d<br>then &lt;b&gt;bold&lt;/b&gt;",
            "dev",
            "https://x.com/dev/status/7",
            "May 1, 2024"
          ),
          url: "https://x.com/dev/status/7",
        },
      });

      const result = yield* xStatusMetadata("https://x.com/dev/status/7");

      expect(result?.title).toBe("if a < b and c > d then <b>bold</b>");
    })
  );

  it.live("a hung oEmbed endpoint falls back to the syndication lookup", () =>
    Effect.gen(function* () {
      answerByHost({
        "cdn.syndication.twimg.com": {
          id_str: "20",
          text: "just setting up my twttr",
          user: { name: "jack", screen_name: "jack" },
        },
        "publish.twitter.com": "hang",
        "publish.x.com": "hang",
      });

      const result = yield* Effect.gen(function* () {
        const lookup = yield* Effect.forkChild(
          xStatusMetadata("https://x.com/jack/status/20")
        );
        for (const _endpoint of ["publish.x.com", "publish.twitter.com"]) {
          yield* Effect.yieldNow;
          yield* TestClock.adjust(Duration.millis(X_FETCH_TIMEOUT_MS));
        }
        return yield* Fiber.join(lookup);
      }).pipe(Effect.provide(TestClock.layer()));

      expect(result?.title).toBe("just setting up my twttr");
    })
  );

  it.live("returns null for non-status URLs without asking X", () =>
    Effect.gen(function* () {
      answerByHost({});
      expect(yield* xStatusMetadata("https://x.com/teak")).toBeNull();
      expect(requested).toEqual([]);
    })
  );
});
