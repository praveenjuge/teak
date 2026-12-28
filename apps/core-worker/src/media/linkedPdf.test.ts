import { describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { failureText } from "../test/effects";
import { FakeBucket } from "../test/testsupport";
import { linkedPdf, parseLinkedPdfParams } from "./linkedPdf";

const KEY = "users/u/cards/stored/file/abc-1706.03762.pdf";
const PDF = "https://arxiv.org/pdf/1706.03762";
const BYTES = new TextEncoder().encode("%PDF-1.7 tiny");

const pdf = (headers: Record<string, string> = {}) =>
  new Response(BYTES, {
    headers: {
      "content-length": String(BYTES.length),
      "content-type": "application/pdf",
      ...headers,
    },
  });

const network = (route: (url: string) => Response) => {
  const requests: Array<{ redirect?: string; url: string }> = [];
  const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ redirect: init?.redirect, url });
    return Promise.resolve(route(url));
  }) as typeof fetch;
  return { fetcher, requests };
};

const store = (
  bucket: FakeBucket,
  fetcher: typeof fetch,
  params = { destinationKey: KEY, url: PDF }
) => linkedPdf({ BUCKET: bucket as unknown as R2Bucket }, params, fetcher);

describe("parseLinkedPdfParams", () => {
  it.live("accepts an arXiv PDF and a user key", () =>
    Effect.gen(function* () {
      expect(
        yield* parseLinkedPdfParams({ destinationKey: KEY, url: PDF })
      ).toEqual({ destinationKey: KEY, url: PDF });
    })
  );

  test.each([
    { destinationKey: KEY, url: "https://evil.example/pdf/1706.03762" },
    { destinationKey: KEY, url: "http://arxiv.org/pdf/1706.03762" },
    { destinationKey: KEY, url: "https://arxiv.org/pdf/1706.03762?redirect=x" },
    { destinationKey: "../other/key", url: PDF },
  ])("refuses %o", (params: Record<string, unknown>) =>
    runTest(
      Effect.gen(function* () {
        expect(yield* failureText(parseLinkedPdfParams(params))).toContain(
          "invalid_linked_pdf_params"
        );
      })
    )
  );
});

describe("storeLinkedPdf", () => {
  it.live("stores the PDF with its type", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      const { fetcher, requests } = network(() => pdf());

      expect(yield* store(bucket, fetcher)).toEqual({
        contentType: "application/pdf",
        reused: false,
        size: BYTES.length,
        stored: true,
      });
      expect(requests).toEqual([{ redirect: "manual", url: PDF }]);
      expect(bucket.objects.get(KEY)?.bytes).toEqual(BYTES);
      expect(bucket.objects.get(KEY)?.httpMetadata).toEqual({
        contentType: "application/pdf",
      });
    })
  );

  it.live("a PDF already stored is reused, not downloaded again", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      yield* Effect.promise(() =>
        bucket.put(KEY, BYTES, {
          httpMetadata: { contentType: "application/pdf" },
        })
      );
      const { fetcher, requests } = network(() => pdf());

      expect(yield* store(bucket, fetcher)).toMatchObject({
        reused: true,
        size: BYTES.length,
        stored: true,
      });
      expect(requests).toEqual([]);
    })
  );

  test.each(["https://www.arxiv.org/pdf/1706.03762v7"])(
    "follows a redirect within arXiv, to %s",
    (location) =>
      runTest(
        Effect.gen(function* () {
          const bucket = new FakeBucket();
          const { fetcher, requests } = network((url) =>
            url === PDF ? Response.redirect(location, 301) : pdf()
          );

          expect((yield* store(bucket, fetcher)).stored).toBe(true);
          expect(requests.map((request) => request.url)).toEqual([
            PDF,
            location,
          ]);
        })
      )
  );

  test.each([
    "https://evil.example/paper.pdf",
    "https://169.254.169.254/latest/meta-data",
  ])("refuses a redirect to %s", (location: string) =>
    runTest(
      Effect.gen(function* () {
        const bucket = new FakeBucket();
        const { fetcher, requests } = network(
          () => new Response(null, { status: 302, headers: { location } })
        );

        expect(yield* store(bucket, fetcher)).toEqual({
          reason: "fetch_failed",
          status: 302,
          stored: false,
        });
        expect(requests).toHaveLength(1);
        expect(bucket.objects.size).toBe(0);
      })
    )
  );

  it.live("stops after three redirects", () =>
    Effect.gen(function* () {
      const { fetcher, requests } = network(() =>
        Response.redirect("https://arxiv.org/pdf/1706.03762", 302)
      );

      expect((yield* store(new FakeBucket(), fetcher)).stored).toBe(false);
      expect(requests).toHaveLength(4);
    })
  );

  test.each([
    [
      "an HTML page",
      () =>
        new Response("<html>", { headers: { "content-type": "text/html" } }),
      "unsupported_type",
    ],
    [
      "200 MB",
      () => pdf({ "content-length": String(200 * 1024 * 1024) }),
      "too_large",
    ],
  ])("%s is not stored", (_name, respond, reason) =>
    runTest(
      Effect.gen(function* () {
        const bucket = new FakeBucket();
        const { fetcher } = network(respond);

        expect(yield* store(bucket, fetcher)).toMatchObject({
          reason,
          stored: false,
        });
        expect(bucket.objects.size).toBe(0);
      })
    )
  );
});
