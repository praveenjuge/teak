import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { CoreEnv as Env } from "../index";
import { failed, failureText } from "../test/effects";
import { localRendererPool } from "../test/localRenderer";
import {
  FakeBucket,
  fakeRendererPool,
  JPEG_BYTES,
  makePng,
  rendererError,
  rendererResponse,
} from "../test/testsupport";
import { imageAnalysis } from "./imageAnalysis";
import { SvgRenderFailed } from "./svg";

const KEY = "users/u/cards/c/file/photo.png";
const SVG_KEY = "users/u/cards/c/file/vector.svg";

describe("image analysis", () => {
  it.live(
    "measures an original replaced after its first read through Image Resizing, not the stale binding read",
    () =>
      Effect.gen(function* () {
        const bucket = new FakeBucket();
        bucket.objects.set(KEY, {
          bytes: makePng(40, 30),
          httpMetadata: { contentType: "image/png" },
        });
        const head = bucket.head.bind(bucket);
        bucket.head = (key: string) => {
          const metadata = head(key);
          bucket.objects.set(KEY, {
            bytes: makePng(80, 60),
            httpMetadata: { contentType: "image/png" },
          });
          return metadata;
        };
        let infoCalls = 0;
        const env = {
          BUCKET: bucket as unknown as R2Bucket,
          FILES_SIGNING_SECRET: "secret",
          IMAGES: {
            info: () => {
              infoCalls += 1;
              return Promise.resolve({ height: 30, width: 40 });
            },
          } as unknown as ImagesBinding,
        } as Env;
        const imageFetch = ((
          _input: RequestInfo | URL,
          init?: RequestInit & { cf?: { image?: Record<string, unknown> } }
        ) =>
          Promise.resolve(
            init?.cf?.image?.format === "json"
              ? Response.json({ original: { height: 60, width: 80 } })
              : new Response(makePng(64, 48), {
                  headers: { "content-type": "image/png" },
                })
          )) as unknown as typeof fetch;

        const result = yield* imageAnalysis(
          env,
          KEY,
          "https://files.teakvault.com",
          imageFetch,
          1_800_000_000
        );

        expect(result).toMatchObject({ height: 60, width: 80 });
        expect(infoCalls).toBe(0);
      })
  );

  it.live(
    "rejects missing dimensions instead of storing transformed dimensions",
    () =>
      Effect.gen(function* () {
        const bucket = new FakeBucket();
        bucket.objects.set(KEY, {
          bytes: makePng(20, 20),
          httpMetadata: { contentType: "image/png" },
        });
        const env = {
          BUCKET: bucket as unknown as R2Bucket,
          FILES_SIGNING_SECRET: "secret",
        } as Env;
        const imageFetch = ((
          _input: RequestInfo | URL,
          init?: RequestInit & { cf?: { image?: Record<string, unknown> } }
        ) =>
          Promise.resolve(
            init?.cf?.image?.format === "json"
              ? Response.json({})
              : new Response(makePng(20, 20))
          )) as unknown as typeof fetch;

        expect(
          yield* failureText(
            imageAnalysis(
              env,
              KEY,
              "https://files.teakvault.com",
              imageFetch,
              1_800_000_000
            )
          )
        ).toContain("image_dimensions_missing");
      })
  );

  it.live(
    "a sample Image Resizing sent as a JPEG gets its colours from the renderer",
    () =>
      Effect.gen(function* () {
        const bucket = new FakeBucket();
        bucket.objects.set(KEY, {
          bytes: makePng(80, 60),
          httpMetadata: { contentType: "image/png" },
        });
        const renderer = fakeRendererPool(() =>
          rendererResponse({ palette: ["#123456"] })
        );
        const env = {
          BUCKET: bucket as unknown as R2Bucket,
          FILES_SIGNING_SECRET: "secret",
          MEDIA_RENDERER: renderer.namespace,
        } as Env;
        const imageFetch = ((
          _input: RequestInfo | URL,
          init?: RequestInit & { cf?: { image?: Record<string, unknown> } }
        ) =>
          Promise.resolve(
            init?.cf?.image?.format === "json"
              ? Response.json({ original: { height: 60, width: 80 } })
              : new Response(JPEG_BYTES, {
                  headers: { "content-type": "image/jpeg" },
                })
          )) as unknown as typeof fetch;

        const result = yield* imageAnalysis(
          env,
          KEY,
          "https://files.teakvault.com",
          imageFetch,
          1_800_000_000
        );

        expect(result).toMatchObject({
          height: 60,
          palette: ["#123456"],
          width: 80,
        });
        expect(renderer.calls.map((call) => call.path)).toEqual([
          "/animation/palette?frames=1",
        ]);
      })
  );

  it.live(
    "a sample neither the Worker nor the renderer reads has no colours",
    () =>
      Effect.gen(function* () {
        const bucket = new FakeBucket();
        bucket.objects.set(KEY, {
          bytes: makePng(80, 60),
          httpMetadata: { contentType: "image/png" },
        });
        const env = {
          BUCKET: bucket as unknown as R2Bucket,
          FILES_SIGNING_SECRET: "secret",
          MEDIA_RENDERER: fakeRendererPool(() =>
            rendererError(415, "unsupported")
          ).namespace,
        } as Env;
        const imageFetch = ((
          _input: RequestInfo | URL,
          init?: RequestInit & { cf?: { image?: Record<string, unknown> } }
        ) =>
          Promise.resolve(
            init?.cf?.image?.format === "json"
              ? Response.json({ original: { height: 60, width: 80 } })
              : new Response(new Uint8Array([1, 2, 3]))
          )) as unknown as typeof fetch;

        const result = yield* imageAnalysis(
          env,
          KEY,
          "https://files.teakvault.com",
          imageFetch,
          1_800_000_000
        );
        expect(result).toMatchObject({ height: 60, palette: [], width: 80 });
      })
  );

  it.live("rasterizes SVG sources for original dimensions and palette", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      bucket.objects.set(SVG_KEY, {
        bytes: new TextEncoder().encode(
          `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80"><rect width="120" height="80" fill="#ff0000"/></svg>`
        ),
        httpMetadata: { contentType: "application/xml" },
      });
      const renderer = localRendererPool();
      const env = {
        BUCKET: bucket as unknown as R2Bucket,
        FILES_SIGNING_SECRET: "secret",
        MEDIA_RENDERER: renderer.namespace,
      } as Env;

      const result = yield* imageAnalysis(
        env,
        SVG_KEY,
        "https://files.teakvault.com",
        () =>
          Promise.reject(new Error("SVG analysis must not use Image Resizing"))
      );

      expect(result).toMatchObject({ height: 80, width: 120 });
      expect(result.palette).toContain("#FF0000");
      expect(renderer.calls.map((call) => call.path)).toEqual([
        "/svg?edge=64&palette=1",
      ]);
    })
  );
});

describe("imageAnalysis failures", () => {
  it.live("an SVG resvg can't draw is an SvgRenderFailed", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      bucket.objects.set(SVG_KEY, {
        bytes: new TextEncoder().encode("<svg"),
        httpMetadata: { contentType: "image/svg+xml" },
      });
      const env = {
        BUCKET: bucket as unknown as R2Bucket,
        FILES_SIGNING_SECRET: "secret",
        MEDIA_RENDERER: localRendererPool().namespace,
      } as Env;
      const failure = yield* Effect.flip(
        imageAnalysis(
          env,
          SVG_KEY,
          "https://files.teakvault.com",
          fetch,
          1_800_000_000
        )
      );
      expect(failure).toBeInstanceOf(SvgRenderFailed);
    })
  );

  it.live("a missing source is OpFailure source_not_found", () =>
    Effect.gen(function* () {
      const env = {
        BUCKET: new FakeBucket() as unknown as R2Bucket,
        FILES_SIGNING_SECRET: "secret",
      } as Env;
      expect(
        yield* failed(imageAnalysis(env, KEY, "https://files.teakvault.com"))
      ).toMatchObject({ _tag: "OpFailure", code: "source_not_found" });
    })
  );
});

it.live("a failed dimensions probe releases an unread image sample", () =>
  Effect.gen(function* () {
    const bucket = new FakeBucket();
    bucket.objects.set(KEY, {
      bytes: makePng(20, 20),
      httpMetadata: { contentType: "image/png" },
    });
    const env = {
      BUCKET: bucket as unknown as R2Bucket,
      FILES_SIGNING_SECRET: "secret",
    } as Env;
    let released = false;
    const sample = new Response(
      new ReadableStream({
        cancel() {
          released = true;
        },
      })
    );
    const fetched = Promise.withResolvers<void>();
    const imageFetch = ((
      _input: RequestInfo | URL,
      init?: RequestInit & { cf?: { image?: { format?: string } } }
    ) =>
      Effect.runPromise(
        Effect.gen(function* () {
          if (init?.cf?.image?.format === "json") {
            yield* Effect.promise(() => fetched.promise);
            return Response.json({});
          }
          fetched.resolve();
          return sample;
        })
      )) as unknown as typeof fetch;
    expect(
      yield* failureText(
        imageAnalysis(env, KEY, "https://files.teakvault.com", imageFetch)
      )
    ).toContain("image_dimensions_missing");
    expect(released).toBe(true);
  })
);
