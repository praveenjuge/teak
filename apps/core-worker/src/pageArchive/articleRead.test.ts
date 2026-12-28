import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { failed } from "../test/effects";
import { extractArticleFromArchive } from "./article";

// The archived page is read through FilesBucket: a transient R2 error is
// tried again, and any other comes back as R2 threw it.

const bucketAnswering = (answers: Array<Error | null>) => {
  let reads = 0;
  return {
    reads: () => reads,
    bucket: {
      get: () => {
        const answer = answers[reads] ?? null;
        reads += 1;
        return answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve(answer);
      },
    } as unknown as R2Bucket,
  };
};

const params = {
  archiveKey: "users/u/cards/c/archive/page.html",
  pageUrl: "https://example.com/post",
} as Parameters<typeof extractArticleFromArchive>[1];

describe("runExtractArticle's archive read", () => {
  it.live("retries a transient R2 error", () =>
    Effect.gen(function* () {
      const fake = bucketAnswering([
        new Error("get: We encountered an internal error (10001)"),
        null,
      ]);
      expect(
        yield* extractArticleFromArchive({ BUCKET: fake.bucket }, params)
      ).toEqual({
        kind: "missing",
      });
      expect(fake.reads()).toBe(2);
    })
  );

  it.live("throws any other R2 error as it was", () =>
    Effect.gen(function* () {
      const denied = new Error("get: Unauthorized (10002)");
      const fake = bucketAnswering([denied]);
      expect(
        yield* failed(
          extractArticleFromArchive({ BUCKET: fake.bucket }, params)
        )
      ).toBe(denied);
      expect(fake.reads()).toBe(1);
    })
  );
});
