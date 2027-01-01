import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { bmpLayout, bmpToPng } from "./bmp";
import { decodePng } from "./pngPixels";

interface Bmp {
  bitsPerPixel: number;
  compression?: number;
  headerBytes?: number;
  height: number;
  masks?: number[];
  /** Blue, green, red and a spare byte for each color. */
  palette?: number[];
  /** Rows as the file holds them, already padded to four bytes. */
  rows: number[];
  width: number;
}

const bmp = ({
  bitsPerPixel,
  compression = 0,
  headerBytes = 40,
  height,
  masks = [],
  palette = [],
  rows,
  width,
}: Bmp): Uint8Array => {
  const core = headerBytes === 12;
  const masksAfter = headerBytes === 40 ? masks.length * 4 : 0;
  const pixelsAt = 14 + headerBytes + masksAfter + palette.length;
  const out = new Uint8Array(pixelsAt + rows.length);
  const view = new DataView(out.buffer);
  out.set([0x42, 0x4d]);
  view.setUint32(2, out.length, true);
  view.setUint32(10, pixelsAt, true);
  view.setUint32(14, headerBytes, true);
  if (core) {
    view.setUint16(18, width, true);
    view.setUint16(20, height, true);
    view.setUint16(24, bitsPerPixel, true);
  } else {
    view.setInt32(18, width, true);
    view.setInt32(22, height, true);
    view.setUint16(28, bitsPerPixel, true);
    view.setUint32(30, compression, true);
    masks.forEach((mask, index) => view.setUint32(54 + index * 4, mask, true));
  }
  out.set(palette, 14 + headerBytes + masksAfter);
  out.set(rows, pixelsAt);
  return out;
};

const converted = (bytes: Uint8Array) =>
  Effect.gen(function* () {
    const layout = yield* bmpLayout(bytes);
    const png = yield* bmpToPng(bytes, layout);
    const { height, pixels, width } = yield* Effect.fromResult(decodePng(png));
    return { height, pixels: [...pixels], width };
  });

const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];
const BLUE = [0, 0, 255, 255];
const WHITE = [255, 255, 255, 255];

describe("bmpToPng", () => {
  const twoByTwo = {
    height: 2,
    pixels: [...RED, ...GREEN, ...BLUE, ...WHITE],
    width: 2,
  };

  it.effect.each<{ file: Bmp; name: string }>([
    {
      name: "24 bits, bottom row first",
      file: {
        bitsPerPixel: 24,
        height: 2,
        rows: [255, 0, 0, 255, 255, 255, 0, 0, 0, 0, 255, 0, 255, 0, 0, 0],
        width: 2,
      },
    },
    {
      name: "24 bits, top row first",
      file: {
        bitsPerPixel: 24,
        height: -2,
        rows: [0, 0, 255, 0, 255, 0, 0, 0, 255, 0, 0, 255, 255, 255, 0, 0],
        width: 2,
      },
    },
    {
      name: "32 bits with an alpha channel nothing fills",
      file: {
        bitsPerPixel: 32,
        compression: 3,
        headerBytes: 124,
        height: -2,
        masks: [0xff_00_00, 0xff_00, 0xff, 0xff_00_00_00],
        rows: [0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0],
        width: 2,
      },
    },
    {
      name: "16 bits with 5-6-5 masks",
      file: {
        bitsPerPixel: 16,
        compression: 3,
        height: -2,
        masks: [0xf8_00, 0x07_e0, 0x00_1f],
        rows: [0x00, 0xf8, 0xe0, 0x07, 0x1f, 0x00, 0xff, 0xff],
        width: 2,
      },
    },
    {
      name: "4 bits with a palette",
      file: {
        bitsPerPixel: 4,
        height: -2,
        palette: [0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0],
        rows: [0x01, 0, 0, 0, 0x23, 0, 0, 0],
        width: 2,
      },
    },
    {
      name: "the old OS/2 header",
      file: {
        bitsPerPixel: 24,
        headerBytes: 12,
        height: 2,
        rows: [255, 0, 0, 255, 255, 255, 0, 0, 0, 0, 255, 0, 255, 0, 0, 0],
        width: 2,
      },
    },
  ])("keeps every pixel of a BMP: $name", ({ file }) =>
    Effect.gen(function* () {
      expect(yield* converted(bmp(file))).toEqual(twoByTwo);
    })
  );

  it.effect("keeps see-through pixels", () =>
    Effect.gen(function* () {
      const file = bmp({
        bitsPerPixel: 32,
        compression: 3,
        headerBytes: 108,
        height: 1,
        masks: [0xff_00_00, 0xff_00, 0xff, 0xff_00_00_00],
        rows: [0, 0, 255, 128, 0, 255, 0, 255],
        width: 2,
      });
      expect((yield* converted(file)).pixels).toEqual([
        255, 0, 0, 128, 0, 255, 0, 255,
      ]);
    })
  );

  it.effect.each([
    {
      name: "one that is cut off",
      bytes: bmp({ bitsPerPixel: 24, height: 9, rows: [1, 2, 3, 0], width: 1 }),
      message: "bmp_cut_off",
    },
    {
      name: "a compressed one",
      bytes: bmp({
        bitsPerPixel: 8,
        compression: 1,
        height: 1,
        rows: [0, 0, 0, 0],
        width: 1,
      }),
      message: "bmp_unsupported",
    },
    {
      name: "text that starts with BM",
      bytes: new TextEncoder().encode("BM is how this long sentence starts."),
      message: "bmp_bad_header",
    },
  ])("refuses $name", ({ bytes, message }) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(bmpLayout(bytes));
      expect(error.message).toBe(message as typeof error.message);
    })
  );
});
