import { describe, expect } from "bun:test";
import { Effect, Fiber } from "effect";
import type { PinnedFetch } from "../../../../packages/shared/files/ssrf";
import { it } from "../../../../packages/shared/testing/effectTest";
import { makeFetcher } from "./handler";
import {
  FETCHER_ARCHIVE_HEADERS,
  FETCHER_BUSY_STATUS,
  FETCHER_JOB_HEADER,
  FETCHER_MAX_JOBS,
} from "./protocol";

const PAGE_URL = "https://site.example/post";
const PUBLIC = "93.184.216.34";

const gzip = (text: string) => Bun.gzipSync(new TextEncoder().encode(text));

const setup = (
  pinnedFetch: PinnedFetch = () => Promise.reject(new Error("offline"))
) => {
  const handle = makeFetcher({
    pinnedFetch,
    resolveDns: () => Promise.resolve([PUBLIC]),
  });
  const post = (path: string, job: unknown, body: Uint8Array<ArrayBuffer>) =>
    handle(
      new Request(`http://fetcher${path}`, {
        body,
        headers: { [FETCHER_JOB_HEADER]: JSON.stringify(job) },
        method: "POST",
      })
    );
  return {
    archive: (
      body: Uint8Array<ArrayBuffer>,
      job: Record<string, unknown> = {}
    ) =>
      post(
        "/archive-page",
        {
          capturedAt: 1,
          pageUrl: PAGE_URL,
          source: "server",
          timeoutMs: 30_000,
          ...job,
        },
        body
      ),
    article: (html: string) =>
      post(
        "/extract-article",
        { pageUrl: PAGE_URL },
        new TextEncoder().encode(html)
      ),
    handle,
  };
};

const words = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `Line ${index} says something worth keeping.`
  ).join(" ");

describe("link fetcher jobs", () => {
  it.live(
    "builds a saved copy from a gzipped page and names its kind and page",
    () =>
      Effect.gen(function* () {
        const { archive } = setup();
        const response = yield* archive(
          gzip(
            `<html><head><title>Post</title></head><body><p>${words(5)}</p></body></html>`
          )
        );
        expect(response.status).toBe(200);
        expect(response.headers.get(FETCHER_ARCHIVE_HEADERS.kind)).toBe("full");
        expect(response.headers.get(FETCHER_ARCHIVE_HEADERS.baseUrl)).toBe(
          PAGE_URL
        );
        const html = yield* Effect.promise(() => response.text());
        expect(html).toContain("Line 4 says something worth keeping.");
        expect(html).toContain('name="teak-archive"');
      })
  );

  it.live(
    "answers 422 for a body that isn't gzip, and 400 for a job it can't read",
    () =>
      Effect.gen(function* () {
        const { archive, handle } = setup();
        const invalid = yield* archive(
          new TextEncoder().encode("<html>plain</html>")
        );
        expect(invalid.status).toBe(422);
        expect(yield* Effect.promise(() => invalid.json())).toEqual({
          error: "skipped",
          reason: "invalid_page",
        });
        for (const job of [
          { pageUrl: "file:///etc/passwd" },
          { source: "elsewhere" },
          { timeoutMs: 60 * 60 * 1000 },
        ]) {
          expect((yield* archive(gzip("<p>x</p>"), job)).status).toBe(400);
        }
        const missing = yield* handle(
          new Request("http://fetcher/archive-page", {
            body: gzip("<p>x</p>"),
            method: "POST",
          })
        );
        expect(missing.status).toBe(400);
      })
  );

  it.live("takes only so many jobs at once; the next is told it's busy", () =>
    Effect.gen(function* () {
      const pending: string[] = [];
      const { promise: released, resolve: release } =
        Promise.withResolvers<void>();
      const { archive } = setup(async (url) => {
        pending.push(url);
        await released;
        return new Response("", { status: 404 });
      });
      const page = gzip(
        '<html><body><p>Post</p><img src="https://cdn.example/a.png" alt=""></body></html>'
      );
      const running = yield* Effect.replicateEffect(
        Effect.forkChild(
          Effect.suspend(() => archive(page)),
          { startImmediately: true }
        ),
        FETCHER_MAX_JOBS
      );
      while (pending.length < FETCHER_MAX_JOBS) {
        yield* Effect.promise(() => Bun.sleep(5));
      }
      expect((yield* archive(page)).status).toBe(FETCHER_BUSY_STATUS);
      release();
      for (const response of yield* Fiber.joinAll(running)) {
        expect(response.status).toBe(200);
      }
      expect((yield* archive(page)).status).toBe(200);
    })
  );

  it.live("parses a saved copy's article, its images left for the Worker", () =>
    Effect.gen(function* () {
      const { article } = setup();
      const image = `data:image/png;base64,${btoa("PNG".repeat(30))}`;
      const response = yield* article(
        `<html lang="en"><body><article><h1>Notes</h1><p>${words(60)}</p><img src="${image}" alt="A chart"><p>${words(60)}</p></article></body></html>`
      );
      expect(response.status).toBe(200);
      const parsed = yield* Effect.promise(() => response.json());
      expect(parsed).toMatchObject({
        candidates: { "0": image },
        kind: "article",
        lang: "en",
      });
      expect(parsed.markdown).toContain("![A chart](teak-candidate:0)");
    })
  );
});
