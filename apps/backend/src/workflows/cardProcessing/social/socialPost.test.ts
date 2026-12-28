import { describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { jsonResponse, socialFetch } from "../../../test/socialFetch";
import { mapOpenGraphSocialPost, socialPostMetadata } from "./socialPost";
import { buildSocialPostText, htmlToText } from "./socialPostHelpers";

describe("fetchSocialPostMetadata", () => {
  test.each([
    [
      "https://bsky.app/profile/did:plc:abc/post/3kabc",
      "https://public.api.bsky.app/",
    ],
    [
      "https://mastodon.social/@a/42",
      "https://mastodon.social/api/v1/statuses/42",
    ],
  ])("asks the right API for %s", (url: string, apiPrefix: string) =>
    runTest(
      Effect.gen(function* () {
        const { deps, requests } = socialFetch(() => undefined);

        expect(yield* socialPostMetadata(url, deps)).toBeNull();
        expect(requests).toHaveLength(1);
        expect(requests[0]).toStartWith(apiPrefix);
      })
    )
  );

  test.each([
    "https://example.com/article",
    "https://www.threads.net/@zuck/post/C8abc123",
  ])("makes no request for %s", (url: string) =>
    runTest(
      Effect.gen(function* () {
        const { deps, requests } = socialFetch(() => jsonResponse({}));

        expect(yield* socialPostMetadata(url, deps)).toBeNull();
        expect(requests).toEqual([]);
      })
    )
  );

  it.live("returns null instead of throwing when the transport fails", () =>
    Effect.gen(function* () {
      const { deps } = socialFetch(() => {
        throw new TypeError("fetch failed");
      });

      expect(
        yield* socialPostMetadata("https://mastodon.social/@a/42", deps)
      ).toBeNull();
    })
  );
});

describe("mapOpenGraphSocialPost", () => {
  const page = { title: "Ada (@ada) on Threads", description: "Hello" };

  test.each([
    ["https://www.threads.net/@ada/post/C8abc", "threads"],
    ["https://www.linkedin.com/posts/ada_hello-activity-7100-abcd", "linkedin"],
    ["https://substack.com/@ada/note/c-1", "substack_notes"],
  ])("maps %s as %s", (url: string, platform: string) => {
    expect<string | undefined>(
      mapOpenGraphSocialPost(url, page)?.platform
    ).toBe(platform);
  });

  test("leaves other pages to the generic preview", () => {
    expect(mapOpenGraphSocialPost("https://example.com/a", page)).toBeNull();
  });
});

describe("social post text", () => {
  test("uses the byline as the description for a short post", () => {
    expect(buildSocialPostText("👋", "Ada on Bluesky")).toEqual({
      title: "👋",
      description: "Ada on Bluesky",
    });
  });

  test("reads post HTML as text, decoding entities and dropping scripts", () => {
    expect(
      htmlToText(
        "<p>Fish &amp; chips &#x1F41F; &lt;3</p><script>steal()</script><style>p{}</style>"
      )
    ).toBe("Fish & chips 🐟 <3");
  });

  test("leaves no tag behind when a script hides inside another tag", () => {
    const text = htmlToText(
      "<p>hi<scr<script>x</script>ipt>alert(1)</script></p>"
    );
    expect(text).not.toMatch(/<\/?[a-z]/i);
  });
});
