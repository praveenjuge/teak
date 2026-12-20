import { describe, expect, test } from "bun:test";
import type { CoreEnv as Env } from "../index";
import {
  buildImageSigningPayload,
  buildImageSourceSigningPayload,
  hmacSha256Hex,
} from "../protocol";
import { localRendererPool } from "../test/localRenderer";
import { FakeBucket, makePng, withObjectGates } from "../test/testsupport";
import { handleImageRequest, handleImageSourceRequest } from "./imageTransform";

const SECRET = "image-test-secret";
const NOW = 1_800_000_000;
const KEY = "users/u1/cards/c1/file/design.png";
const SVG_KEY = "users/u1/cards/c1/file/design.svg";

const makeEnv = (contentType = "image/png"): Env => {
  const bucket = new FakeBucket();
  bucket.objects.set(KEY, {
    bytes: makePng(32, 24),
    httpMetadata: { contentType },
  });
  return withObjectGates({
    BUCKET: bucket as unknown as R2Bucket,
    FILES_SIGNING_SECRET: SECRET,
  });
};

const signedImageRequest = async (
  rendition: "tiny" | "compact" | "detail" | "grid",
  accept = "image/avif,image/webp",
  key = KEY,
  expiresAt = String(NOW + 3600)
): Promise<Request> => {
  const signature = await hmacSha256Hex(
    SECRET,
    buildImageSigningPayload({ expiresAt, key, rendition })
  );
  return new Request(
    `https://files.teakvault.com/__images/v1/${rendition}/${encodeURIComponent(key)}?exp=${expiresAt}&sig=${signature}`,
    { headers: { accept } }
  );
};

describe("Cloudflare image transformations", () => {
  test("binds access to a fixed rendition and sends a private source request", async () => {
    const request = await signedImageRequest("grid");
    let capturedUrl = "";
    let capturedInit: (RequestInit & { cf?: Record<string, unknown> }) | null =
      null;
    const response = await handleImageRequest(
      request,
      makeEnv(),
      (input, init) => {
        capturedUrl = String(input);
        capturedInit = init ?? null;
        return Promise.resolve(
          new Response(makePng(16, 12), {
            headers: { "content-type": "image/avif" },
          })
        );
      },
      NOW
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/avif");
    expect(capturedUrl).toBe(
      `https://files.teakvault.com/__image-source/v1/${encodeURIComponent(KEY)}`
    );
    expect(new Headers(capturedInit?.headers).get("authorization")).toMatch(
      /^Teak [0-9]+:[a-f0-9]{64}$/u
    );
  });

  test("serves a grid URL at a narrower tile width, and only those widths", async () => {
    const grid = await signedImageRequest("grid");
    let capturedInit:
      | (RequestInit & { cf?: { image?: Record<string, unknown> } })
      | null = null;
    const fetchImage = (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedInit = init ?? null;
      return Promise.resolve(
        new Response(makePng(16, 12), {
          headers: { "content-type": "image/avif" },
        })
      );
    };
    const narrow = await handleImageRequest(
      new Request(`${grid.url}&w=384`, { headers: grid.headers }),
      makeEnv(),
      fetchImage,
      NOW
    );
    expect(narrow.status).toBe(200);
    expect(capturedInit?.cf?.image?.width).toBe(384);

    const odd = await handleImageRequest(
      new Request(`${grid.url}&w=300`, { headers: grid.headers }),
      makeEnv(),
      fetchImage,
      NOW
    );
    expect(odd.status).toBe(404);

    const detail = await signedImageRequest("detail");
    const notGrid = await handleImageRequest(
      new Request(`${detail.url}&w=384`, { headers: detail.headers }),
      makeEnv(),
      fetchImage,
      NOW
    );
    expect(notGrid.status).toBe(404);
  });

  test("rejects a valid signature reused for another rendition", async () => {
    const grid = await signedImageRequest("grid");
    const url = new URL(grid.url);
    url.pathname = url.pathname.replace("/grid/", "/detail/");
    const response = await handleImageRequest(
      new Request(url),
      makeEnv(),
      async () => new Response(),
      NOW
    );
    expect(response.status).toBe(403);
  });

  test("does not expose the source route without Image Resizing provenance", async () => {
    const expiresAt = String(NOW + 120);
    const signature = await hmacSha256Hex(
      SECRET,
      buildImageSourceSigningPayload({ expiresAt, key: KEY })
    );
    const url = `https://files.teakvault.com/__image-source/v1/${encodeURIComponent(KEY)}`;
    const authorization = `Teak ${expiresAt}:${signature}`;

    const direct = await handleImageSourceRequest(
      new Request(url, { headers: { authorization } }),
      makeEnv(),
      undefined,
      NOW
    );
    expect(direct.status).toBe(403);

    const internal = await handleImageSourceRequest(
      new Request(url, {
        headers: { authorization, via: "image-resizing" },
      }),
      makeEnv(),
      undefined,
      NOW
    );
    expect(internal.status).toBe(200);
    expect(internal.headers.get("content-type")).toBe("image/png");
  });

  test("falls back only for browser-renderable originals", async () => {
    const request = await signedImageRequest("detail", "image/webp");
    const fallback = await handleImageRequest(
      request,
      makeEnv(),
      async () => new Response(null, { status: 502 }),
      NOW
    );
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get("content-type")).toBe("image/png");

    const unavailable = await handleImageRequest(
      request,
      makeEnv("image/heic"),
      async () => new Response(null, { status: 415 }),
      NOW
    );
    expect(unavailable.status).toBe(415);
  });

  test("rejects expired, missing, and non-image rendition requests", async () => {
    const expired = await signedImageRequest(
      "grid",
      "image/webp",
      KEY,
      String(NOW - 1)
    );
    expect(
      (await handleImageRequest(expired, makeEnv(), undefined, NOW)).status
    ).toBe(410);

    const missing = await signedImageRequest(
      "grid",
      "image/webp",
      "users/u1/cards/c1/file/missing.png"
    );
    expect(
      (await handleImageRequest(missing, makeEnv(), undefined, NOW)).status
    ).toBe(404);

    const nonImage = await signedImageRequest("grid");
    expect(
      (
        await handleImageRequest(
          nonImage,
          makeEnv("application/pdf"),
          undefined,
          NOW
        )
      ).status
    ).toBe(415);
  });

  test("rejects oversized SVG sources before rasterization", async () => {
    const bucket = new FakeBucket();
    bucket.objects.set(SVG_KEY, {
      bytes: new Uint8Array(10 * 1024 * 1024 + 1),
      httpMetadata: { contentType: "image/svg+xml" },
    });
    const request = await signedImageRequest("detail", "image/webp", SVG_KEY);
    const response = await handleImageRequest(
      request,
      withObjectGates({
        BUCKET: bucket as unknown as R2Bucket,
        FILES_SIGNING_SECRET: SECRET,
      }),
      undefined,
      NOW
    );

    expect(response.status).toBe(413);
  });

  test("draws an SVG tile in the media renderer and serves it as a PNG", async () => {
    const bucket = new FakeBucket();
    bucket.objects.set(SVG_KEY, {
      bytes: new TextEncoder().encode(
        `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600"><rect width="1200" height="600" fill="#00ff00"/></svg>`
      ),
      httpMetadata: { contentType: "image/svg+xml" },
    });
    const renderer = localRendererPool();
    const request = await signedImageRequest("grid", "image/webp", SVG_KEY);
    const response = await handleImageRequest(
      request,
      withObjectGates({
        BUCKET: bucket as unknown as R2Bucket,
        FILES_SIGNING_SECRET: SECRET,
        MEDIA_RENDERER: renderer.namespace,
      }),
      undefined,
      NOW
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    const png = new Uint8Array(await response.arrayBuffer());
    const view = new DataView(png.buffer);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([512, 256]);
    expect(renderer.calls.map((call) => call.path)).toEqual(["/svg?edge=512"]);
  });
});
