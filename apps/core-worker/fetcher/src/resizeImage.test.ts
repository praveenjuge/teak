import { describe, expect } from "bun:test";
import { PhotonImage } from "@cf-wasm/photon/others";
import photonWasm from "@cf-wasm/photon/photon.wasm" with { type: "file" };
import { Effect } from "effect";
import { it } from "../../../../packages/effect-test/src/index";
import { createPhotonResizer, RESIZE_MAX_PIXELS } from "./resizeImage";

const resizeImage = createPhotonResizer(await Bun.file(photonWasm).bytes());

const noisyPng = (width: number, height: number, alpha = 255) => {
  const pixels = new Uint8Array(width * height * 4);
  let seed = 7;
  for (let index = 0; index < pixels.length; index += 1) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    pixels[index] = index % 4 === 3 ? alpha : seed % 256;
  }
  const image = new PhotonImage(pixels, width, height);
  try {
    return image.get_bytes();
  } finally {
    image.free();
  }
};

const asset = (
  body: Uint8Array,
  width: number,
  height: number,
  type = "image/png"
) => ({
  body,
  contentType: type,
  height,
  width,
});

const dimensions = (bytes: Uint8Array) => {
  const image = PhotonImage.new_from_byteslice(bytes);
  try {
    return [image.get_width(), image.get_height()];
  } finally {
    image.free();
  }
};

describe("the archive's image resizer", () => {
  it.live(
    "scales a wide opaque image to the width asked, as a smaller JPEG",
    () =>
      Effect.gen(function* () {
        const png = noisyPng(2000, 1000);
        const resized = yield* resizeImage(asset(png, 2000, 1000), 1600);
        expect(resized).toMatchObject({
          contentType: "image/jpeg",
          height: 800,
          width: 1600,
        });
        expect(resized?.body.byteLength).toBeLessThan(png.byteLength);
        expect(dimensions(resized?.body as Uint8Array)).toEqual([1600, 800]);
      })
  );

  it.live("keeps transparency as PNG", () =>
    Effect.gen(function* () {
      const resized = yield* resizeImage(
        asset(noisyPng(1800, 300, 128), 1800, 300),
        1600
      );
      expect(resized?.contentType).toBe("image/png");
      expect(dimensions(resized?.body as Uint8Array)).toEqual([1600, 267]);
    })
  );

  it.live(
    "leaves GIFs, huge images and unreadable bytes as they are, and keeps working",
    () =>
      Effect.gen(function* () {
        const png = noisyPng(2000, 1000);
        expect(
          yield* resizeImage(asset(png, 2000, 1000, "image/gif"), 1600)
        ).toBeNull();
        expect(
          yield* resizeImage(asset(png, RESIZE_MAX_PIXELS, 2), 1600)
        ).toBeNull();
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
