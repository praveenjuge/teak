import { describe, expect } from "bun:test";
import { crc32, deflateSync } from "node:zlib";
import { Effect, Result } from "effect";
import { it } from "../../../../packages/shared/testing/effectTest";
import { decodePng } from "../../src/images/pngPixels";
import { RESIZE_MAX_PIXELS, resizeImage } from "./resizeImage";

const asset = (
  body: Uint8Array,
  width: number,
  height: number,
  contentType = "image/png"
) => ({ body, contentType, height, width });

const describeImage = (bytes: Uint8Array) =>
  Effect.promise(() => new Bun.Image(bytes).metadata());

const pixelAt = (bytes: Uint8Array, x: number, y: number) =>
  Effect.promise(() => new Bun.Image(bytes).png().bytes()).pipe(
    Effect.map((png) => {
      const { pixels, width } = Result.getOrThrow(decodePng(png));
      return [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
    })
  );

const chunk = (type: string, data: Uint8Array) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length);
  out.write(type, 4);
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};

/** An RGBA PNG of noise, so it never compresses to less than its resize. */
const noise = (width: number, height: number, alpha = 255) => {
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0]);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  const rows = new Uint8Array((width * 4 + 1) * height);
  let seed = 7;
  for (let index = 0; index < rows.length; index += 1) {
    const column = index % (width * 4 + 1);
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    if (column > 0) {
      rows[index] = column % 4 === 0 ? alpha : seed % 256;
    }
  }
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(rows)),
      chunk("IEND", new Uint8Array()),
    ])
  );
};

const jpegOf = (png: Uint8Array) =>
  Effect.promise(() => new Bun.Image(png).jpeg({ quality: 95 }).bytes());

/** The JPEG with an EXIF block saying "turn me a quarter clockwise". */
const turned = (jpeg: Uint8Array) => {
  const exif = [
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a,
    0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
  ];
  return new Uint8Array([...jpeg.subarray(0, 2), ...exif, ...jpeg.subarray(2)]);
};

describe("the archive's image resizer", () => {
  it.live("scales a wide PNG to the width asked, as a smaller WebP", () =>
    Effect.gen(function* () {
      const png = noise(2000, 1000);
      const resized = yield* resizeImage(asset(png, 2000, 1000), 1600);
      expect(resized).toMatchObject({
        contentType: "image/webp",
        height: 800,
        width: 1600,
      });
      expect(resized?.body.byteLength).toBeLessThan(png.byteLength);
      expect(yield* describeImage(resized?.body as Uint8Array)).toEqual({
        format: "webp",
        height: 800,
        width: 1600,
      });
    })
  );

  it.live("keeps transparency", () =>
    Effect.gen(function* () {
      const resized = yield* resizeImage(
        asset(noise(1800, 300, 128), 1800, 300),
        1600
      );
      expect((yield* pixelAt(resized?.body as Uint8Array, 800, 100))[3]).toBe(
        128
      );
    })
  );

  it.live("keeps a JPEG a JPEG, turned the way its EXIF says", () =>
    Effect.gen(function* () {
      const jpeg = yield* jpegOf(noise(2000, 1800));
      expect(
        yield* resizeImage(asset(jpeg, 2000, 1800, "image/jpeg"), 1600)
      ).toMatchObject({ contentType: "image/jpeg", height: 1440, width: 1600 });
      expect(
        yield* resizeImage(asset(turned(jpeg), 2000, 1800, "image/jpeg"), 1600)
      ).toMatchObject({
        contentType: "image/jpeg",
        height: 1777,
        width: 1600,
      });
    })
  );

  it.live(
    "leaves GIFs, huge images and unreadable bytes as they are, and keeps working",
    () =>
      Effect.gen(function* () {
        const png = noise(2000, 1000);
        expect(
          yield* resizeImage(asset(png, 2000, 1000, "image/gif"), 1600)
        ).toBeNull();
        // The file's own header counts, whatever size came with it.
        const huge = png.slice();
        new DataView(huge.buffer).setUint32(16, RESIZE_MAX_PIXELS);
        expect(yield* resizeImage(asset(huge, 2000, 1000), 1600)).toBeNull();
        expect(
          yield* resizeImage(
            asset(new Uint8Array(64).fill(1), 2000, 1000),
            1600
          )
        ).toBeNull();
        expect(yield* resizeImage(asset(png, 2000, 1000), 1600)).not.toBeNull();
      })
  );
});
