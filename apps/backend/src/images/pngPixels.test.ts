import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Result } from "effect";
import { MAX_SVG_SOURCE_BYTES as RENDERER_MAX_SVG_SOURCE_BYTES } from "../../container/src/jobs/svg";
import { makePng } from "../test/testsupport";
import { paletteFromPng } from "./palette";
import { decodePng } from "./pngPixels";
import { MAX_SVG_SOURCE_BYTES } from "./svg";

const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};
const png = (
  width: number,
  height: number,
  colorType: number,
  rows: number[][],
  extra: Uint8Array[] = [],
  bitDepth = 8
) => {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = bitDepth;
  header[9] = colorType;
  const raw = new Uint8Array(rows.flat());
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk("IHDR", header),
    ...extra.flatMap((part) => [...part]),
    ...chunk("IDAT", new Uint8Array(deflateSync(raw))),
    ...chunk("IEND", new Uint8Array()),
  ]);
};

describe("decodePng", () => {
  it("the Worker and the renderer share one SVG size limit", () => {
    expect(MAX_SVG_SOURCE_BYTES).toBe(RENDERER_MAX_SVG_SOURCE_BYTES);
  });

  it("decodes RGBA with every filter", () => {
    // Rows use filters 0 to 4 in turn.
    const rows = [0, 1, 2, 3, 4].map((filter, y) => [
      filter,
      ...[0, 1, 2].flatMap((x) => [
        x * 60 + y * 7,
        200 - x * 30,
        y * 40,
        255 - x * 50,
      ]),
    ]);
    const bytes = png(3, 5, 6, rows);
    // Unfiltered by another decoder (Photon).
    expect(Array.from(Result.getOrThrow(decodePng(bytes)).pixels)).toEqual(
      [
        [0, 200, 0, 255, 60, 170, 0, 205, 120, 140, 0, 155],
        [7, 200, 40, 255, 74, 114, 80, 204, 201, 254, 120, 103],
        [21, 144, 120, 254, 148, 28, 160, 153, 79, 138, 200, 2],
        [31, 16, 180, 126, 170, 192, 34, 88, 9, 49, 237, 200],
        [59, 216, 84, 125, 2, 130, 194, 37, 150, 189, 141, 99],
      ].flat()
    );
  });

  it("decodes RGB, grey and grey with alpha", () => {
    expect(
      Array.from(
        Result.getOrThrow(decodePng(png(1, 1, 2, [[0, 1, 2, 3]]))).pixels
      )
    ).toEqual([1, 2, 3, 255]);
    expect(
      Array.from(Result.getOrThrow(decodePng(png(1, 1, 0, [[0, 9]]))).pixels)
    ).toEqual([9, 9, 9, 255]);
    expect(
      Array.from(Result.getOrThrow(decodePng(png(1, 1, 4, [[0, 9, 7]]))).pixels)
    ).toEqual([9, 9, 9, 7]);
  });

  it("decodes a palette image with transparency", () => {
    const bytes = png(
      2,
      1,
      3,
      [[0, 0, 1]],
      [
        chunk("PLTE", new Uint8Array([255, 0, 0, 0, 0, 255])),
        chunk("tRNS", new Uint8Array([255, 0])),
      ]
    );
    expect(Array.from(Result.getOrThrow(decodePng(bytes)).pixels)).toEqual([
      255, 0, 0, 255, 0, 0, 255, 0,
    ]);
  });

  it("unpacks 1-bit palette rows, padded to a byte", () => {
    // 10 pixels a row: 0b10110000 0b01000000 and 0b01001111 0b11000000.
    const bytes = png(
      10,
      2,
      3,
      [
        [0, 0b1011_0000, 0b0100_0000],
        [0, 0b0100_1111, 0b1100_0000],
      ],
      [chunk("PLTE", new Uint8Array([0, 192, 64, 240, 160, 0]))],
      1
    );
    const colours = [
      [0, 192, 64, 255],
      [240, 160, 0, 255],
    ];
    expect(Array.from(Result.getOrThrow(decodePng(bytes)).pixels)).toEqual(
      [1, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 1].flatMap(
        (index) => colours[index] ?? []
      )
    );
  });

  it("scales 2-bit grey to 0-255", () => {
    const bytes = png(4, 1, 0, [[0, 0b0001_1011]], [], 2);
    expect(
      Array.from(Result.getOrThrow(decodePng(bytes)).pixels).filter(
        (_, index) => index % 4 === 0
      )
    ).toEqual([0, 85, 170, 255]);
  });

  it("reads the high byte of 16-bit samples", () => {
    const bytes = png(
      1,
      1,
      2,
      [[0, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc]],
      [],
      16
    );
    expect(Array.from(Result.getOrThrow(decodePng(bytes)).pixels)).toEqual([
      0x12, 0x56, 0x9a, 255,
    ]);
  });

  it("refuses what isn't a PNG, and interlaced PNGs", () => {
    expect(() =>
      Result.getOrThrow(decodePng(new Uint8Array([1, 2, 3])))
    ).toThrow("png_signature_invalid");
    const interlaced = png(1, 1, 2, [[0, 1, 2, 3]]);
    interlaced[8 + 8 + 12] = 1;
    expect(() => Result.getOrThrow(decodePng(interlaced))).toThrow(
      "png_interlaced"
    );
  });

  it.live("paletteFromPng names the colour of a sample", () =>
    Effect.gen(function* () {
      const palette = yield* paletteFromPng(makePng(8, 8));
      expect(palette.length).toBeGreaterThan(0);
    })
  );
});
