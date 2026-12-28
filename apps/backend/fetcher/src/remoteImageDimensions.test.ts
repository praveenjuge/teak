import { describe, expect, test } from "bun:test";
import {
  MAX_REMOTE_IMAGE_PIXELS,
  readRemoteImageDimensions,
} from "./remoteImageDimensions";

const pngWithDimensions = (width: number, height: number) => {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
};

describe("readRemoteImageDimensions", () => {
  test("reads dimensions without decoding image pixels", () => {
    expect(readRemoteImageDimensions(pngWithDimensions(1200, 630))).toEqual({
      height: 630,
      width: 1200,
    });
  });

  // The start of real 37x91 files, up to where each format keeps its size.
  test.each([
    [
      "avif",
      "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAMAAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAJQAAAFsAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAOG1kYXQ=",
    ],
    ["bmp", "Qk0GKAAAAAAAADYAAAAoAAAAJQAAAFsAAAA="],
    ["gif", "R0lGODdhJQBbAA=="],
    [
      "jpeg",
      "/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCABbACU=",
    ],
    ["webp", "UklGRlIAAABXRUJQVlA4IEYAAADwAwCdASolAFsA"],
    ["webp lossless", "UklGRiQAAABXRUJQVlA4TBcAAAAvJIAWAA=="],
    ["webp extended", "UklGRp4AAABXRUJQVlA4WAoAAAAYAAAAJAAAWgAA"],
    ["tiff", "SUkqAAgAAAACAAABAwABAAAAJQAAAAEBBAABAAAAWwAAAA=="],
  ])("reads a %s header", (_format, header) => {
    expect(readRemoteImageDimensions(Buffer.from(header, "base64"))).toEqual({
      height: 91,
      width: 37,
    });
  });

  test("takes an icon's largest picture, where zero means 256", () => {
    const icon = new Uint8Array(6 + 2 * 16);
    icon.set([0, 0, 1, 0, 2, 0]);
    icon.set([32, 32], 6);
    expect(readRemoteImageDimensions(icon)).toEqual({
      height: 256,
      width: 256,
    });
  });

  test.each([
    ['width="40" height="20px"', { height: 20, width: 40 }],
    ['viewBox="0 0 300 150"', { height: 150, width: 300 }],
    [
      'width="100%" height="100%" viewBox="0,0,30,15"',
      { height: 15, width: 30 },
    ],
    ['width="60" viewBox="0 0 300 150"', { height: 30, width: 60 }],
    ['height="60" viewBox="0 0 300 150"', { height: 60, width: 120 }],
  ])("sizes an SVG with %s", (attributes, size) => {
    const svg = `<?xml version="1.0"?><!-- Drawn --><!DOCTYPE svg [<!ENTITY ns "http://example.com/">]><svg ${attributes}><rect width="1" height="1"/></svg>`;
    expect(readRemoteImageDimensions(new TextEncoder().encode(svg))).toEqual(
      size
    );
  });

  test("refuses a page that only contains an SVG", () => {
    const page = `<html><svg width="10" height="10"></svg></html>`;
    expect(
      readRemoteImageDimensions(new TextEncoder().encode(page))
    ).toBeNull();
  });

  test("rejects malformed or zero-sized images", () => {
    expect(readRemoteImageDimensions(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(readRemoteImageDimensions(pngWithDimensions(0, 10))).toBeNull();
  });

  test("rejects malicious ICNS data without throwing", () => {
    // GHSA-w3rx-r6r6-pgpr: image-size ICNS DoS. Must not throw or loop.
    const icns = new Uint8Array([
      0x69, 0x63, 0x6e, 0x73, 0x00, 0x00, 0x00, 0x10, 0x69, 0x63, 0x30, 0x39,
      0x00, 0x00, 0x00, 0x08, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(readRemoteImageDimensions(icns)).toBeNull();
    expect(
      readRemoteImageDimensions(new Uint8Array([0x69, 0x63, 0x6e, 0x73]))
    ).toBeNull();
  });

  test("rejects zero-sized HEIF/AVIF boxes without throwing", () => {
    // GHSA-5p2g-fcmc-qvqq: HEIF/AVIF with zero-sized boxes must not hang or OOM.
    const heifZeroBox = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x69, 0x66, 0x31,
      0x00, 0x00, 0x00, 0x00, 0x6d, 0x69, 0x66, 0x31, 0x68, 0x65, 0x69, 0x63,
      0x00, 0x00, 0x00, 0x00, 0x6d, 0x65, 0x74, 0x61,
    ]);
    expect(readRemoteImageDimensions(heifZeroBox)).toBeNull();
    const avifZeroBox = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66,
      0x00, 0x00, 0x00, 0x00, 0x61, 0x76, 0x69, 0x66, 0x6d, 0x69, 0x66, 0x31,
      0x00, 0x00, 0x00, 0x00, 0x6d, 0x65, 0x74, 0x61,
    ]);
    expect(readRemoteImageDimensions(avifZeroBox)).toBeNull();
  });

  test("rejects malformed SVG without DoS", () => {
    // Only the first 10 KB is searched for the root element.
    const malformedSvg = new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg" width="x" height="y"><g>${"a".repeat(20_000)}</g></svg>`
    );
    expect(readRemoteImageDimensions(malformedSvg)).toBeNull();
    const noDimSvg = new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg"></svg>`
    );
    expect(readRemoteImageDimensions(noDimSvg)).toBeNull();
    const entitySvg = new TextEncoder().encode(
      `<!DOCTYPE svg [<!ENTITY x "aaaa">]><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">&x;</svg>`
    );
    const result = readRemoteImageDimensions(entitySvg);
    expect(
      result === null || (result.width === 10 && result.height === 10)
    ).toBe(true);
  });

  test("rejects excessive dimensions beyond 32-megapixel budget", () => {
    expect(readRemoteImageDimensions(pngWithDimensions(8000, 5000))).toBeNull();
    expect(
      readRemoteImageDimensions(pngWithDimensions(10_000, 4000))
    ).toBeNull();
    const atBudget = Math.floor(Math.sqrt(MAX_REMOTE_IMAGE_PIXELS));
    expect(
      readRemoteImageDimensions(pngWithDimensions(atBudget, atBudget))
    ).not.toBeNull();
  });
});
