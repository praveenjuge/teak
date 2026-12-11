import { describe, expect, test } from "bun:test";
import { runExtractArticle } from "./article";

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
} as Parameters<typeof runExtractArticle>[1];

describe("runExtractArticle's archive read", () => {
  test("retries a transient R2 error", async () => {
    const fake = bucketAnswering([
      new Error("get: We encountered an internal error (10001)"),
      null,
    ]);
    expect(await runExtractArticle({ BUCKET: fake.bucket }, params)).toEqual({
      kind: "missing",
    });
    expect(fake.reads()).toBe(2);
  });

  test("throws any other R2 error as it was", async () => {
    const denied = new Error("get: Unauthorized (10002)");
    const fake = bucketAnswering([denied]);
    await expect(
      runExtractArticle({ BUCKET: fake.bucket }, params)
    ).rejects.toBe(denied);
    expect(fake.reads()).toBe(1);
  });
});
