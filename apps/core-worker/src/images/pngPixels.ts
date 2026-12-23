import { Data, Result } from "effect";
import { unzlibSync } from "fflate";

/** A PNG this decoder doesn't read: damaged, interlaced or too large. */
export class PngRefused extends Data.TaggedError("PngRefused")<{
  readonly cause?: unknown;
  readonly message: `png_${string}`;
}> {}

const refuse = (message: PngRefused["message"], cause?: unknown) =>
  Result.fail(new PngRefused({ cause, message }));

/**
 * The most pixels decoded. The palette reads a 64 × 64 sample, so anything
 * far past that is refused rather than inflated.
 */
export const MAX_PNG_PIXELS = 1024 * 1024;

export interface PngPixels {
  height: number;
  /** Straight (not premultiplied) RGBA, four bytes a pixel. */
  pixels: Uint8Array;
  width: number;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** The bit depths PNG allows for each colour type. */
const BIT_DEPTHS: Record<number, readonly number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

const ascii = (bytes: Uint8Array, start: number) =>
  String.fromCharCode(...bytes.subarray(start, start + 4));

const paeth = (left: number, up: number, upLeft: number) => {
  const estimate = left + up - upLeft;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toUpLeft = Math.abs(estimate - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) {
    return left;
  }
  return toUp <= toUpLeft ? up : upLeft;
};

/** Undoes PNG's per-row filters in place, row by row. */
const unfilter = (
  data: Uint8Array,
  height: number,
  rowBytes: number,
  bytesPerPixel: number
): Result.Result<Uint8Array, PngRefused> => {
  const out = new Uint8Array(height * rowBytes);
  for (let row = 0; row < height; row++) {
    const filter = data[row * (rowBytes + 1)];
    const source = row * (rowBytes + 1) + 1;
    const target = row * rowBytes;
    for (let index = 0; index < rowBytes; index++) {
      const raw = data[source + index] ?? 0;
      const left =
        index >= bytesPerPixel ? (out[target + index - bytesPerPixel] ?? 0) : 0;
      const up = row > 0 ? (out[target - rowBytes + index] ?? 0) : 0;
      const upLeft =
        row > 0 && index >= bytesPerPixel
          ? (out[target - rowBytes + index - bytesPerPixel] ?? 0)
          : 0;
      let value: number;
      switch (filter) {
        case 0:
          value = raw;
          break;
        case 1:
          value = raw + left;
          break;
        case 2:
          value = raw + up;
          break;
        case 3:
          value = raw + Math.floor((left + up) / 2);
          break;
        case 4:
          value = raw + paeth(left, up, upLeft);
          break;
        default:
          return refuse("png_filter_invalid");
      }
      out[target + index] = value % 256;
    }
  }
  return Result.succeed(out);
};

/**
 * Decodes a small, non-interlaced PNG (every colour type and bit depth) to
 * RGBA in plain JavaScript, so the palette needs no WASM codec in the
 * Worker. Refuses anything else.
 */
export const decodePng = (
  bytes: Uint8Array
): Result.Result<PngPixels, PngRefused> => {
  if (!SIGNATURE.every((value, index) => bytes[index] === value)) {
    return refuse("png_signature_invalid");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  const chunks: Uint8Array[] = [];
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = ascii(bytes, offset + 4);
    const start = offset + 8;
    if (start + length + 4 > bytes.length) {
      return refuse("png_truncated");
    }
    const data = bytes.subarray(start, start + length);
    if (type === "IHDR") {
      width = view.getUint32(start);
      height = view.getUint32(start + 4);
      bitDepth = data[8] ?? 0;
      colorType = data[9] ?? -1;
      if (data[12] !== 0) {
        return refuse("png_interlaced");
      }
    } else if (type === "PLTE") {
      palette = data;
    } else if (type === "tRNS") {
      transparency = data;
    } else if (type === "IDAT") {
      chunks.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset = start + length + 4;
  }
  const channels = CHANNELS[colorType];
  if (
    !(channels && width > 0 && height > 0) ||
    width * height > MAX_PNG_PIXELS ||
    !BIT_DEPTHS[colorType]?.includes(bitDepth) ||
    (colorType === 3 && !palette)
  ) {
    return refuse("png_unsupported");
  }
  const compressed = new Uint8Array(
    chunks.reduce((total, chunk) => total + chunk.length, 0)
  );
  let at = 0;
  for (const chunk of chunks) {
    compressed.set(chunk, at);
    at += chunk.length;
  }
  const bitsPerPixel = channels * bitDepth;
  // Filters work on whole bytes: a pixel under a byte counts as one.
  const bytesPerPixel = Math.max(1, bitsPerPixel / 8);
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
  const unzipped = Result.try(() => unzlibSync(compressed));
  if (Result.isFailure(unzipped)) {
    return refuse("png_data_invalid", unzipped.failure);
  }
  const inflated = unzipped.success;
  if (inflated.length < height * (rowBytes + 1)) {
    return refuse("png_truncated");
  }
  const unfiltered = unfilter(inflated, height, rowBytes, bytesPerPixel);
  if (Result.isFailure(unfiltered)) {
    return Result.fail(unfiltered.failure);
  }
  const raw = unfiltered.success;
  const pixels = new Uint8Array(width * height * 4);
  const levels = 2 ** bitDepth;
  // The `channel`th sample of the pixel at `column` in `row`, as 0-255 for
  // grey or colour, or as a palette index. A 16-bit sample keeps its high
  // byte; one under 8 bits is unpacked from its byte, high bits first.
  const sample = (row: number, column: number, channel: number) => {
    const bit = (column * channels + channel) * bitDepth;
    const byte = raw[row * rowBytes + Math.floor(bit / 8)] ?? 0;
    if (bitDepth >= 8) {
      return byte;
    }
    const value = Math.floor(byte / 2 ** (8 - bitDepth - (bit % 8))) % levels;
    return colorType === 3 ? value : Math.round((value * 255) / (levels - 1));
  };
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const out = (row * width + column) * 4;
      if (colorType === 3) {
        const index = sample(row, column, 0);
        pixels[out] = palette?.[index * 3] ?? 0;
        pixels[out + 1] = palette?.[index * 3 + 1] ?? 0;
        pixels[out + 2] = palette?.[index * 3 + 2] ?? 0;
        pixels[out + 3] = transparency?.[index] ?? 255;
      } else if (colorType === 0 || colorType === 4) {
        const gray = sample(row, column, 0);
        pixels[out] = gray;
        pixels[out + 1] = gray;
        pixels[out + 2] = gray;
        pixels[out + 3] = colorType === 4 ? sample(row, column, 1) : 255;
      } else {
        pixels[out] = sample(row, column, 0);
        pixels[out + 1] = sample(row, column, 1);
        pixels[out + 2] = sample(row, column, 2);
        pixels[out + 3] = colorType === 6 ? sample(row, column, 3) : 255;
      }
    }
  }
  return Result.succeed({ height, pixels, width });
};
