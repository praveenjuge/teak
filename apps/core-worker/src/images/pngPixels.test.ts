import { describe, expect, test } from "bun:test";
import { crc32, deflateSync } from "node:zlib";
import { PhotonImage } from "@cf-wasm/photon";
import { Effect } from "effect";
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
  extra: Uint8Array[] = []
) => {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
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
  test("the Worker and the renderer share one SVG size limit", () => {
    expect(MAX_SVG_SOURCE_BYTES).toBe(RENDERER_MAX_SVG_SOURCE_BYTES);
  });

  test("decodes RGBA with every filter the same as Photon", () => {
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
    const photon = PhotonImage.new_from_byteslice(bytes);
    try {
      expect(Array.from(decodePng(bytes).pixels)).toEqual(
        Array.from(photon.get_raw_pixels())
      );
    } finally {
      photon.free();
    }
  });

  test("decodes RGB, grey and grey with alpha", () => {
    expect(Array.from(decodePng(png(1, 1, 2, [[0, 1, 2, 3]])).pixels)).toEqual([
      1, 2, 3, 255,
    ]);
    expect(Array.from(decodePng(png(1, 1, 0, [[0, 9]])).pixels)).toEqual([
      9, 9, 9, 255,
    ]);
    expect(Array.from(decodePng(png(1, 1, 4, [[0, 9, 7]])).pixels)).toEqual([
      9, 9, 9, 7,
    ]);
  });

  test("decodes a palette image with transparency", () => {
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
    expect(Array.from(decodePng(bytes).pixels)).toEqual([
      255, 0, 0, 255, 0, 0, 255, 0,
    ]);
  });

  test("refuses what isn't a PNG, and interlaced PNGs", () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow(
      "png_signature_invalid"
    );
    const interlaced = png(1, 1, 2, [[0, 1, 2, 3]]);
    interlaced[8 + 8 + 12] = 1;
    expect(() => decodePng(interlaced)).toThrow("png_interlaced");
  });

  test("paletteFromPng names the colour of a sample", async () => {
    const palette = await Effect.runPromise(paletteFromPng(makePng(8, 8)));
    expect(palette.length).toBeGreaterThan(0);
  });
});
