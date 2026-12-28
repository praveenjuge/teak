import { Result } from "effect";
import { Parser } from "htmlparser2";

export const MAX_REMOTE_IMAGE_PIXELS = 32 * 1024 * 1024;

interface Dimensions {
  height: number;
  width: number;
}

/** Reads past the end throw a RangeError, which means "not an image". */
type Reader = (view: DataView) => Dimensions | null;

const ascii = (view: DataView, offset: number, length: number) => {
  let text = "";
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(view.getUint8(offset + index));
  }
  return text;
};

const readPng: Reader = (view) =>
  ascii(view, 12, 4) === "IHDR"
    ? { height: view.getUint32(20), width: view.getUint32(16) }
    : null;

const readGif: Reader = (view) => ({
  height: view.getUint16(8, true),
  width: view.getUint16(6, true),
});

const readPsd: Reader = (view) => ({
  height: view.getUint32(14),
  width: view.getUint32(18),
});

const readBmp: Reader = (view) => {
  const headerSize = view.getUint32(14, true);
  if (headerSize < 12) {
    return null;
  }
  // A top-down bitmap has a negative height.
  return headerSize === 12
    ? {
        height: Math.abs(view.getInt16(20, true)),
        width: view.getInt16(18, true),
      }
    : {
        height: Math.abs(view.getInt32(22, true)),
        width: view.getInt32(18, true),
      };
};

/** The icon's largest picture. A zero byte means 256 pixels. */
const readIco: Reader = (view) => {
  let largest = { height: 0, width: 0 };
  const count = view.getUint16(4, true);
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16;
    const width = view.getUint8(entry) || 256;
    const height = view.getUint8(entry + 1) || 256;
    if (width > largest.width || height > largest.height) {
      largest = { height, width };
    }
  }
  return largest;
};

/** Start-of-frame markers hold the size: C0 to CF, less DHT, JPG and DAC. */
const isJpegFrame = (marker: number) =>
  marker >= 0xc0 &&
  marker <= 0xcf &&
  marker !== 0xc4 &&
  marker !== 0xc8 &&
  marker !== 0xcc;

const readJpeg: Reader = (view) => {
  let offset = 2;
  while (offset < view.byteLength) {
    // Some files have stray bytes between segments, or padded markers.
    while (view.getUint8(offset) !== 0xff) {
      offset += 1;
    }
    while (view.getUint8(offset) === 0xff) {
      offset += 1;
    }
    const marker = view.getUint8(offset);
    offset += 1;
    if (isJpegFrame(marker)) {
      return {
        height: view.getUint16(offset + 3),
        width: view.getUint16(offset + 5),
      };
    }
    // End of image, or pixel data before any frame.
    if (marker === 0xd9 || marker === 0xda) {
      return null;
    }
    const standalone = marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd8);
    offset += standalone ? 0 : Math.max(2, view.getUint16(offset));
  }
  return null;
};

const readUint24 = (view: DataView, offset: number) =>
  view.getUint16(offset, true) + view.getUint8(offset + 2) * 0x1_00_00;

/** The first chunk after the RIFF header says which kind of WebP this is. */
const readWebp: Reader = (view) => {
  const chunk = ascii(view, 12, 4);
  if (chunk === "VP8X") {
    return {
      height: readUint24(view, 27) + 1,
      width: readUint24(view, 24) + 1,
    };
  }
  if (chunk === "VP8L" && view.getUint8(20) === 0x2f) {
    const bits = view.getUint32(21, true);
    return {
      height: (Math.floor(bits / 0x40_00) % 0x40_00) + 1,
      width: (bits % 0x40_00) + 1,
    };
  }
  if (chunk === "VP8 " && ascii(view, 23, 3) === "\x9d\x01\x2a") {
    return {
      height: view.getUint16(28, true) % 0x40_00,
      width: view.getUint16(26, true) % 0x40_00,
    };
  }
  return null;
};

const readTiff: Reader = (view) => {
  const littleEndian = view.getUint8(0) === 0x49;
  const directory = view.getUint32(4, littleEndian);
  const count = view.getUint16(directory, littleEndian);
  const size = { height: 0, width: 0 };
  for (let index = 0; index < count; index += 1) {
    const entry = directory + 2 + index * 12;
    const tag = view.getUint16(entry, littleEndian);
    if (tag === 256 || tag === 257) {
      const short = view.getUint16(entry + 2, littleEndian) === 3;
      size[tag === 256 ? "width" : "height"] = short
        ? view.getUint16(entry + 8, littleEndian)
        : view.getUint32(entry + 8, littleEndian);
    }
  }
  return size;
};

/** The boxes on the way to an AVIF or HEIC image's sizes. */
const HEIF_CONTAINERS = new Set(["meta", "iprp", "ipco"]);

/**
 * AVIF and HEIC: the largest `ispe` size, as smaller ones are tiles and
 * thumbnails. Each box moves forward by at least its 8-byte header.
 */
const readHeif: Reader = (view) => {
  let largest: Dimensions | null = null;
  let offset = 0;
  while (offset + 8 <= view.byteLength) {
    const size = view.getUint32(offset);
    const type = ascii(view, offset + 4, 4);
    if (size < 8) {
      return largest;
    }
    if (type === "ispe") {
      const width = view.getUint32(offset + 12);
      const height = view.getUint32(offset + 16);
      if (!largest || width * height > largest.width * largest.height) {
        largest = { height, width };
      }
    }
    if (HEIF_CONTAINERS.has(type)) {
      // `meta` is a full box: four bytes of version and flags come first.
      offset += type === "meta" ? 12 : 8;
    } else {
      offset += size;
    }
  }
  return largest;
};

/** An SVG's root element comes this early, or the file isn't read. */
const SVG_HEADER_BYTES = 10 * 1024;

const svgLength = (value: string | undefined) =>
  value && !value.includes("%") ? Number.parseFloat(value) : undefined;

const readSvg: Reader = (view) => {
  const header = new Uint8Array(
    view.buffer,
    view.byteOffset,
    Math.min(view.byteLength, SVG_HEADER_BYTES)
  );
  let root:
    | { attributes: Partial<Record<string, string>>; name: string }
    | undefined;
  const parser = new Parser(
    {
      onopentag: (name, attributes) => {
        root ??= { attributes, name };
      },
    },
    { xmlMode: true }
  );
  parser.write(new TextDecoder().decode(header));
  if (!(root && (root.name === "svg" || root.name.endsWith(":svg")))) {
    return null;
  }
  const { attributes } = root;
  const width = svgLength(attributes.width);
  const height = svgLength(attributes.height);
  if (width !== undefined && height !== undefined) {
    return { height, width };
  }
  const viewBox = (attributes.viewBox ?? attributes.viewbox ?? "")
    .trim()
    .split(/[\s,]+/u)
    .map(Number.parseFloat);
  const [, , boxWidth = 0, boxHeight = 0] = viewBox;
  if (!(boxWidth > 0 && boxHeight > 0)) {
    return null;
  }
  if (width !== undefined) {
    return { height: (width * boxHeight) / boxWidth, width };
  }
  if (height !== undefined) {
    return { height, width: (height * boxWidth) / boxHeight };
  }
  return { height: boxHeight, width: boxWidth };
};

/** Where each format's signature sits, and how to read its size. */
const FORMATS: readonly [offset: number, signature: string, read: Reader][] = [
  [0, "\x89PNG\r\n\x1a\n", readPng],
  [0, "\xff\xd8\xff", readJpeg],
  [8, "WEBP", readWebp],
  [4, "ftyp", readHeif],
  [0, "GIF87a", readGif],
  [0, "GIF89a", readGif],
  [0, "BM", readBmp],
  [0, "\0\0\x01\0", readIco],
  [0, "II*\0", readTiff],
  [0, "MM\0*", readTiff],
  [0, "8BPS\0\x01", readPsd],
];

/**
 * An untrusted image's size, read from its header alone: no pixels are
 * decoded and no native code runs. Null for anything that isn't an image of a
 * known format with a real size inside the pixel budget.
 */
export const readRemoteImageDimensions = (
  bytes: Uint8Array
): { height: number; width: number } | null =>
  Result.try(() => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const start = ascii(view, 0, Math.min(16, bytes.byteLength));
    const format = FORMATS.find(([offset, signature]) =>
      start.startsWith(signature, offset)
    );
    const dimensions = (format?.[2] ?? readSvg)(view);
    if (!dimensions) {
      return null;
    }
    const { height, width } = dimensions;
    if (
      !(height > 0 && width > 0) ||
      width > MAX_REMOTE_IMAGE_PIXELS / height
    ) {
      return null;
    }
    return { height, width };
  }).pipe(Result.getOrElse(() => null));
