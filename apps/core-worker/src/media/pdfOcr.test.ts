import { mock } from "bun:test";
import { expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { runOp } from "../test/opsHarness";
import {
  FakeBucket,
  fakeRendererPool,
  makePng,
  rendererError,
  rendererResponse,
} from "../test/testsupport";

const sourceKey = "users/u/cards/c/file/doc.pdf";
const source = () => {
  const bucket = new FakeBucket();
  bucket.objects.set(sourceKey, {
    bytes: new Uint8Array([1, 2, 3]),
    httpMetadata: { contentType: "application/pdf" },
  });
  return bucket as unknown as R2Bucket;
};
const page = (number: number) =>
  rendererResponse(
    { page: { width: 4, height: 4 }, pages: 3, pageNumber: number },
    [{ name: "page", type: "image/png", bytes: makePng(4, 4) }]
  );

it.live(
  "PDF OCR skips unreadable text after three attempts and stops at the requested page limit",
  () =>
    Effect.gen(function* () {
      const run = mock()
        .mockResolvedValueOnce("bad")
        .mockResolvedValueOnce("bad")
        .mockResolvedValueOnce("bad")
        .mockResolvedValueOnce('{"text":"Page two"}');
      const pool = fakeRendererPool((call) =>
        page(call.path.includes("page=2") ? 2 : 1)
      );
      const { body } = yield* Effect.promise(() =>
        runOp(
          {
            BUCKET: source(),
            MEDIA_RENDERER: pool.namespace,
            AI: { run } as unknown as Ai,
          },
          "ocr-pdf-pages",
          { sourceKey, maxPages: 2 }
        )
      );
      expect(body.data).toEqual({
        pageCount: 3,
        pagesRead: 2,
        text: "Page two",
      });
      expect(pool.calls).toHaveLength(2);
      expect(run).toHaveBeenCalledTimes(4);
    })
);

it.live("a renderer refusal after page one keeps already recognized text", () =>
  Effect.gen(function* () {
    const run = mock().mockResolvedValueOnce('{"text":"First page"}');
    const pool = fakeRendererPool((call) =>
      call.path.includes("page=2") ? rendererError(415, "encrypted") : page(1)
    );
    const { body } = yield* Effect.promise(() =>
      runOp(
        {
          BUCKET: source(),
          MEDIA_RENDERER: pool.namespace,
          AI: { run } as unknown as Ai,
        },
        "ocr-pdf-pages",
        { sourceKey, maxPages: 3 }
      )
    );
    expect(body.data).toEqual({
      pageCount: 3,
      pagesRead: 1,
      text: "First page",
    });
    expect(pool.calls).toHaveLength(2);
    expect(run).toHaveBeenCalledTimes(1);
  })
);
