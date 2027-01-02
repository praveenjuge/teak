import { expect, it } from "@teak/shared/testing/effectTest";
import { Deferred, Effect } from "effect";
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

/** A JPEG the fake model can tell from the others by its last byte. */
const jpegOf = (page: number) => new Uint8Array([0xff, 0xd8, 0xff, page]);
const jpegPage = (number: number) =>
  rendererResponse({ pages: 3, pageNumber: number }, [
    { name: "page", type: "image/jpeg", bytes: jpegOf(number) },
  ]);
const pageAsked = (path: string) =>
  Number(new URL(path, "http://renderer").searchParams.get("page") ?? 1);

const readPdf = (
  pool: ReturnType<typeof fakeRendererPool>,
  answer: (page: number) => Effect.Effect<string>,
  maxPages = 3
) =>
  Effect.gen(function* () {
    const asked: number[] = [];
    const run = (_model: string, input: unknown) => {
      const sent = JSON.stringify(input);
      const page = [1, 2, 3].find((number) =>
        sent.includes(`data:image/jpeg;base64,${jpegOf(number).toBase64()}`)
      );
      asked.push(page ?? 0);
      return Effect.runPromise(answer(page ?? 0));
    };
    const { body } = yield* Effect.promise(() =>
      runOp(
        {
          BUCKET: source(),
          MEDIA_RENDERER: pool.namespace,
          AI: { run } as unknown as Ai,
        },
        "ocr-pdf-pages",
        { sourceKey, maxPages }
      )
    );
    return { asked, body };
  });

const text = (value: string) => Effect.succeed(JSON.stringify({ text: value }));

it.live("reads the pages side by side, and keeps them in order", () =>
  Effect.gen(function* () {
    // Page 1 isn't read until the model has been sent page 3: one page at a
    // time would wait for ever.
    const lastPageSent = yield* Deferred.make<void>();
    const pool = fakeRendererPool((call) => jpegPage(pageAsked(call.path)));
    const { body } = yield* readPdf(pool, (page) =>
      page === 3
        ? Effect.andThen(
            Deferred.succeed(lastPageSent, undefined),
            text("Third")
          )
        : Effect.andThen(
            Deferred.await(lastPageSent),
            text(page === 1 ? "First" : "Second")
          )
    );
    expect(body.data).toEqual({
      pageCount: 3,
      pagesRead: 3,
      text: "First\n\nSecond\n\nThird",
    });
    expect(pool.calls.map((call) => pageAsked(call.path))).toEqual([1, 2, 3]);
  })
);

it.live(
  "skips a page it can't read after three attempts and stops at the requested page limit",
  () =>
    Effect.gen(function* () {
      const pool = fakeRendererPool((call) => jpegPage(pageAsked(call.path)));
      const { asked, body } = yield* readPdf(
        pool,
        (page) => (page === 1 ? Effect.succeed("bad") : text("Page two")),
        2
      );
      expect(body.data).toEqual({
        pageCount: 3,
        pagesRead: 2,
        text: "Page two",
      });
      expect(pool.calls).toHaveLength(2);
      expect(asked.toSorted()).toEqual([1, 1, 1, 2]);
    })
);

it.live("a renderer refusal after page one keeps already recognized text", () =>
  Effect.gen(function* () {
    const pool = fakeRendererPool((call) =>
      pageAsked(call.path) === 2 ? rendererError(415, "encrypted") : jpegPage(1)
    );
    const { asked, body } = yield* readPdf(pool, () => text("First page"));
    expect(body.data).toEqual({
      pageCount: 3,
      pagesRead: 1,
      text: "First page",
    });
    expect(pool.calls).toHaveLength(2);
    expect(asked).toEqual([1]);
  })
);

it.live("reads the PNG an older renderer image answers", () =>
  Effect.gen(function* () {
    const png = makePng(4, 4);
    const pool = fakeRendererPool(() =>
      rendererResponse(
        { page: { width: 4, height: 4 }, pages: 1, pageNumber: 1 },
        [{ name: "page", type: "image/png", bytes: png }]
      )
    );
    const sent: string[] = [];
    const run = (_model: string, input: unknown) => {
      sent.push(JSON.stringify(input));
      return Effect.runPromise(text("Old page"));
    };
    const { body } = yield* Effect.promise(() =>
      runOp(
        {
          BUCKET: source(),
          MEDIA_RENDERER: pool.namespace,
          AI: { run } as unknown as Ai,
        },
        "ocr-pdf-pages",
        { sourceKey }
      )
    );
    expect(body.data).toEqual({ pageCount: 1, pagesRead: 1, text: "Old page" });
    expect(sent[0]).toContain(`data:image/png;base64,${png.toBase64()}`);
  })
);

it.live(
  "a renderer that fails on a later page fails at once, whatever is still being read",
  () =>
    Effect.gen(function* () {
      const pool = fakeRendererPool((call) =>
        pageAsked(call.path) === 2
          ? rendererError(500, "internal")
          : jpegPage(1)
      );
      // Page 1 never answers: waiting for its read would hang.
      const { body } = yield* readPdf(pool, () => Effect.never);
      expect(body.ok).toBe(false);
    })
);
