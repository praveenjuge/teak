/* eslint-disable no-bitwise -- A BMP packs its pixels and channels into bits. */
import { crc32 } from "node:zlib";
import { Data, Effect, Stream } from "effect";

// Cloudflare's image decoders read no BMP, so nothing could check, resize or
// describe one. An uploaded BMP is kept as a PNG instead, which loses nothing.

/** A BMP this doesn't read: cut off, compressed, or of an unknown layout. */
export class BmpRefused extends Data.TaggedError("BmpRefused")<{
  readonly message: `bmp_${string}`;
}> {}

/** A readable BMP whose PNG couldn't be made now, which may pass. */
export class BmpNotConverted extends Data.TaggedError("BmpNotConverted")<{
  readonly cause: unknown;
}> {}

/** The largest BMP turned into a PNG: a 24-bit picture of a 4K screen fits. */
export const MAX_BMP_BYTES = 25 * 1024 * 1024;

/**
 * What turning a BMP into a PNG may hold at once, over the BMP's own size: the
 * BMP, and at worst as much again for the PNG's parts and for the whole.
 */
export const BMP_MEMORY_FACTOR = 3;

/** Few colors take few bits, so a small file can still be a huge picture. */
const MAX_BMP_PIXELS = 50_000_000;

const BI_RGB = 0;
const BI_BITFIELDS = 3;
const BI_ALPHABITFIELDS = 6;
const FILE_HEADER_BYTES = 14;
/** `BITMAPCOREHEADER`, the OS/2 header with 16-bit sizes. */
const CORE_HEADER_BYTES = 12;
const INFO_HEADER_BYTES = 40;
/** Headers from here on hold the masks, with an alpha mask after the three. */
const V3_HEADER_BYTES = 56;

export const isBmp = (bytes: Uint8Array): boolean =>
  bytes.length > FILE_HEADER_BYTES + CORE_HEADER_BYTES &&
  bytes[0] === 0x42 &&
  bytes[1] === 0x4d;

export interface BmpLayout {
  readonly bitsPerPixel: number;
  readonly height: number;
  /** Red, green, blue and alpha; a mask of 0 is a channel it doesn't have. */
  readonly masks: readonly [number, number, number, number];
  /** Three bytes for each color: red, green, blue. */
  readonly palette: Uint8Array;
  readonly pixelsAt: number;
  readonly rowBytes: number;
  readonly topDown: boolean;
  readonly width: number;
}

const refuse = (message: BmpRefused["message"]) =>
  Effect.fail(new BmpRefused({ message }));

const defaultMasks = (bitsPerPixel: number): BmpLayout["masks"] =>
  bitsPerPixel === 16
    ? [0x7c_00, 0x03_e0, 0x00_1f, 0]
    : [0xff_00_00, 0xff_00, 0xff, 0];

const readPalette = (
  bytes: Uint8Array,
  start: number,
  entryBytes: number,
  colors: number
): Uint8Array => {
  const palette = new Uint8Array(colors * 3);
  for (let color = 0; color < colors; color++) {
    const at = start + color * entryBytes;
    palette[color * 3] = bytes[at + 2] ?? 0;
    palette[color * 3 + 1] = bytes[at + 1] ?? 0;
    palette[color * 3 + 2] = bytes[at] ?? 0;
  }
  return palette;
};

/** Reads a BMP's headers, and checks that all of its pixels are there. */
export const bmpLayout = Effect.fnUntraced(function* (
  bytes: Uint8Array
): Effect.fn.Return<BmpLayout, BmpRefused> {
  if (!isBmp(bytes)) {
    return yield* refuse("bmp_not_bmp");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pixelsAt = view.getUint32(10, true);
  const headerBytes = view.getUint32(14, true);
  const core = headerBytes === CORE_HEADER_BYTES;
  if (
    !(core || headerBytes >= INFO_HEADER_BYTES) ||
    FILE_HEADER_BYTES + headerBytes > Math.min(pixelsAt, bytes.length)
  ) {
    return yield* refuse("bmp_bad_header");
  }
  const width = core ? view.getUint16(18, true) : view.getInt32(18, true);
  const signedHeight = core
    ? view.getUint16(20, true)
    : view.getInt32(22, true);
  const bitsPerPixel = view.getUint16(core ? 24 : 28, true);
  const compression = core ? BI_RGB : view.getUint32(30, true);
  const height = Math.abs(signedHeight);
  if (width <= 0 || height === 0 || width * height > MAX_BMP_PIXELS) {
    return yield* refuse("bmp_bad_size");
  }
  const masked =
    compression === BI_BITFIELDS || compression === BI_ALPHABITFIELDS;
  if (
    ![1, 4, 8, 16, 24, 32].includes(bitsPerPixel) ||
    !(compression === BI_RGB || masked) ||
    (masked && bitsPerPixel !== 16 && bitsPerPixel !== 32)
  ) {
    return yield* refuse("bmp_unsupported");
  }
  // With the plain 40-byte header, the masks come right after it.
  const maskAt = FILE_HEADER_BYTES + INFO_HEADER_BYTES;
  const hasAlphaMask =
    headerBytes >= V3_HEADER_BYTES || compression === BI_ALPHABITFIELDS;
  if (masked && maskAt + (hasAlphaMask ? 16 : 12) > bytes.length) {
    return yield* refuse("bmp_bad_header");
  }
  const masks: BmpLayout["masks"] = masked
    ? [
        view.getUint32(maskAt, true),
        view.getUint32(maskAt + 4, true),
        view.getUint32(maskAt + 8, true),
        hasAlphaMask ? view.getUint32(maskAt + 12, true) : 0,
      ]
    : defaultMasks(bitsPerPixel);
  const rowBytes = Math.ceil((width * bitsPerPixel) / 32) * 4;
  if (pixelsAt + rowBytes * height > bytes.length) {
    return yield* refuse("bmp_cut_off");
  }
  const colors = bitsPerPixel > 8 ? 0 : 2 ** bitsPerPixel;
  return {
    bitsPerPixel,
    height,
    masks,
    palette: readPalette(
      // A shorter palette ends where the pixels start.
      bytes.subarray(0, pixelsAt),
      FILE_HEADER_BYTES + headerBytes,
      core ? 3 : 4,
      colors
    ),
    pixelsAt,
    rowBytes,
    topDown: signedHeight < 0,
    width,
  };
});

/** Reads one channel out of a pixel, stretched to 8 bits. */
const channelReader = (mask: number) => {
  if (mask === 0) {
    return () => 255;
  }
  const shift = 31 - Math.clz32(mask & -mask);
  const max = mask >>> shift;
  return (pixel: number) =>
    Math.round((((pixel & mask) >>> shift) * 255) / max);
};

/** Many programs write an alpha channel they never fill: all of it is 0. */
const alphaIsEmpty = (bytes: Uint8Array, layout: BmpLayout): boolean => {
  const { bitsPerPixel, height, masks, pixelsAt, rowBytes, width } = layout;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pixelBytes = bitsPerPixel / 8;
  for (let row = 0; row < height; row++) {
    for (let x = 0; x < width; x++) {
      const at = pixelsAt + row * rowBytes + x * pixelBytes;
      const pixel =
        pixelBytes === 2 ? view.getUint16(at, true) : view.getUint32(at, true);
      if ((pixel & masks[3]) !== 0) {
        return false;
      }
    }
  }
  return true;
};

/** Writes row `row`, from the top, to `out` from `at`. */
type RowReader = (row: number, out: Uint8Array, at: number) => void;

const rowReader = (bytes: Uint8Array, layout: BmpLayout): RowReader => {
  const { bitsPerPixel, height, masks, palette, pixelsAt, rowBytes, width } =
    layout;
  const startOf = (row: number) =>
    pixelsAt + (layout.topDown ? row : height - 1 - row) * rowBytes;
  if (bitsPerPixel <= 8) {
    const perByte = 8 / bitsPerPixel;
    const indexMask = 2 ** bitsPerPixel - 1;
    return (row, out, at) => {
      const start = startOf(row);
      for (let x = 0; x < width; x++) {
        const byte = bytes[start + Math.floor(x / perByte)] as number;
        const shift = 8 - bitsPerPixel * ((x % perByte) + 1);
        const color = ((byte >> shift) & indexMask) * 3;
        out[at + x * 3] = palette[color] as number;
        out[at + x * 3 + 1] = palette[color + 1] as number;
        out[at + x * 3 + 2] = palette[color + 2] as number;
      }
    };
  }
  if (bitsPerPixel === 24) {
    return (row, out, at) => {
      const start = startOf(row);
      for (let x = 0; x < width * 3; x += 3) {
        out[at + x] = bytes[start + x + 2] as number;
        out[at + x + 1] = bytes[start + x + 1] as number;
        out[at + x + 2] = bytes[start + x] as number;
      }
    };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const channels = (masks[3] === 0 ? masks.slice(0, 3) : masks).map(
    channelReader
  );
  const pixelBytes = bitsPerPixel / 8;
  return (row, out, at) => {
    const start = startOf(row);
    let to = at;
    for (let x = 0; x < width; x++) {
      const from = start + x * pixelBytes;
      const pixel =
        pixelBytes === 2
          ? view.getUint16(from, true)
          : view.getUint32(from, true);
      for (const read of channels) {
        out[to] = read(pixel);
        to += 1;
      }
    }
  };
};

const PNG_SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

const CHUNK_OVERHEAD = 12;

/** Writes a chunk whose data comes in `parts` to `out`; answers where it ends. */
const writeChunk = (
  out: Uint8Array,
  at: number,
  type: string,
  parts: readonly Uint8Array[]
): number => {
  const view = new DataView(out.buffer);
  const dataAt = at + 8;
  out.set(new TextEncoder().encode(type), at + 4);
  let end = dataAt;
  for (const part of parts) {
    out.set(part, end);
    end += part.length;
  }
  view.setUint32(at, end - dataAt);
  view.setUint32(end, crc32(out.subarray(at + 4, end)));
  return end + 4;
};

/** How many pixels' worth of rows are compressed at a time. */
const PIXELS_AT_ONCE = 256 * 1024;

/** The rows as PNG's data: a filter byte before each, compressed in parts. */
const pngRows = (layout: BmpLayout, readRow: RowReader, channels: number) => {
  const { height, width } = layout;
  const lineBytes = 1 + width * channels;
  const atOnce = Math.max(1, Math.floor(PIXELS_AT_ONCE / width));
  let row = 0;
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull: (controller) => {
      const rows = Math.min(atOnce, height - row);
      const lines = new Uint8Array(rows * lineBytes);
      for (let line = 0; line < rows; line++) {
        readRow(row + line, lines, line * lineBytes + 1);
      }
      row += rows;
      controller.enqueue(lines);
      if (row === height) {
        controller.close();
      }
    },
  }).pipeThrough(new CompressionStream("deflate"));
};

/** The same picture as a PNG: 8 bits a channel, with alpha if it has any. */
export const bmpToPng = Effect.fn("images.bmpToPng")(function* (
  bytes: Uint8Array,
  given: BmpLayout
): Effect.fn.Return<Uint8Array<ArrayBuffer>, BmpNotConverted> {
  const [red, green, blue, alpha] = given.masks;
  const layout: BmpLayout =
    alpha !== 0 && alphaIsEmpty(bytes, given)
      ? { ...given, masks: [red, green, blue, 0] }
      : given;
  const channels = layout.masks[3] === 0 ? 3 : 4;
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, layout.width);
  view.setUint32(4, layout.height);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  const compressed = yield* Stream.fromReadableStream({
    evaluate: () => pngRows(layout, rowReader(bytes, layout), channels),
    onError: (cause) => new BmpNotConverted({ cause }),
  }).pipe(Stream.runCollect);
  const size = compressed.reduce((sum, { length }) => sum + length, 0);
  const out = new Uint8Array(
    PNG_SIGNATURE.length + header.length + size + CHUNK_OVERHEAD * 3
  );
  out.set(PNG_SIGNATURE);
  let at = writeChunk(out, PNG_SIGNATURE.length, "IHDR", [header]);
  at = writeChunk(out, at, "IDAT", compressed);
  writeChunk(out, at, "IEND", []);
  return out;
});
