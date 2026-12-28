import { readFileSync } from "node:fs";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { heifExifLocation, parseTiffExif, readExifFacts } from "./exif";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));

const readerOf = (bytes: Uint8Array) => ({
  read: (offset: number, length: number) =>
    Effect.succeed(bytes.slice(offset, offset + length)),
  size: bytes.length,
});

const FIXTURE_FACTS = {
  exposureTime: 0.004,
  fNumber: 2.8,
  focalLength: 35,
  iso: 400,
  make: "Teak Camera Co",
  model: "Fixture One",
  takenAtClock: Date.parse("2026-05-17T14:30:05Z"),
  takenAtOffset: 330,
};

const tiffFromJpeg = (jpeg: Uint8Array): Uint8Array => {
  const marker = Buffer.from(jpeg).indexOf(Buffer.from("Exif\0\0", "latin1"));
  const length =
    (jpeg[marker - 2] as number) * 256 + (jpeg[marker - 1] as number);
  return jpeg.slice(marker + 6, marker - 2 + length);
};

const withOffset = (offset: string): Uint8Array => {
  expect(offset).toHaveLength(6);
  const tiff = tiffFromJpeg(fixture("fixture-exif.jpg"));
  const text = Buffer.from(tiff).toString("latin1").replace("+05:30", offset);
  return new Uint8Array(Buffer.from(text, "latin1"));
};

const box = (type: string, ...parts: Uint8Array[]): Uint8Array => {
  const size = 8 + parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  out.set(new TextEncoder().encode(type), 4);
  let offset = 8;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const bytes = (...values: number[]) => new Uint8Array(values);
const u16 = (value: number) => {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value);
  return out;
};
const u32 = (value: number) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
};

const heifWithEmptyExtents = (items: number): Uint8Array => {
  const ftyp = box("ftyp", new TextEncoder().encode("heic"), u32(0));
  const infe = box(
    "infe",
    bytes(2, 0, 0, 0),
    u16(1),
    u16(0),
    new TextEncoder().encode("Exif"),
    bytes(0)
  );
  const iinf = box("iinf", bytes(0, 0, 0, 0), u16(1), infe);
  const entries = new Uint8Array(items * 6);
  for (let item = 0; item < items; item++) {
    entries.set([...u16(2), ...u16(0), ...u16(0xff_ff)], item * 6);
  }
  const iloc = box("iloc", bytes(0, 0, 0, 0), u16(0), u16(items), entries);
  return new Uint8Array([
    ...ftyp,
    ...box("meta", bytes(0, 0, 0, 0), iinf, iloc),
  ]);
};

describe("heifExifLocation", () => {
  it("gives up at once on an iloc whose extents claim more than the box holds", () => {
    const heif = heifWithEmptyExtents(40_000);
    expect(heif.length).toBeLessThan(256 * 1024);
    const started = performance.now();
    expect(heifExifLocation(heif)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("readExifFacts", () => {
  it.live(
    "reads camera, exposure and capture time from a JPEG but never its GPS location",
    () =>
      Effect.gen(function* () {
        const jpeg = fixture("fixture-exif.jpg");
        const { read, size } = readerOf(jpeg);
        const facts = yield* readExifFacts(read, size);
        expect(facts).toEqual(FIXTURE_FACTS);
      })
  );

  it.live("returns null for images without EXIF", () =>
    Effect.gen(function* () {
      for (const name of ["fixture.png", "fixture.heic"]) {
        const { read, size } = readerOf(fixture(name));
        expect(yield* readExifFacts(read, size)).toBeNull();
      }
    })
  );

  it("ignores corrupt IFD offsets instead of throwing", () => {
    const tiff = tiffFromJpeg(fixture("fixture-exif.jpg"));
    const corrupt = tiff.slice();
    new DataView(corrupt.buffer).setUint32(4, 0xff_ff_ff_00, tiff[0] === 0x49);
    expect(parseTiffExif(corrupt)).toBeNull();
    expect(parseTiffExif(tiff.slice(0, 20))).toBeNull();
  });

  it("keeps the camera's clock time and stores a west-of-UTC offset as negative minutes", () => {
    const facts = parseTiffExif(withOffset("-08:00"));
    expect(facts?.takenAtClock).toBe(FIXTURE_FACTS.takenAtClock);
    expect(facts?.takenAtOffset).toBe(-480);
    expect(facts).not.toHaveProperty("takenAt");
  });

  it("leaves out an offset that is not a real zone and reads the time as UTC", () => {
    for (const offset of ["+25:00", "+05:75"]) {
      const facts = parseTiffExif(withOffset(offset));
      expect(facts?.takenAtClock).toBe(FIXTURE_FACTS.takenAtClock);
      expect(facts).not.toHaveProperty("takenAtOffset");
    }
  });
});
