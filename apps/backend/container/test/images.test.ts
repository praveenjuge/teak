import { Effect, Fiber } from "effect";
import {
  describe,
  expect,
  it,
} from "../../../../packages/shared/testing/effectTest";
import { RENDERER_URL, render } from "./helpers";

const encode = (text: string) => new TextEncoder().encode(text);
const pngSize = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

const STRIPES = encode(
  `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150"><rect width="150" height="150" fill="#ff0000"/><rect x="150" width="150" height="150" fill="#0000ff"/></svg>`
);

describe.skipIf(!RENDERER_URL)("renderer image jobs", () => {
  it.live("draws an SVG with resvg from the compiled binary", () =>
    Effect.gen(function* () {
      const result = yield* render("/svg?edge=100&palette=1", STRIPES);
      expect(result.status).toBe(200);
      expect(result.manifest).toMatchObject({
        facts: null,
        height: 50,
        originalHeight: 150,
        originalWidth: 300,
        width: 100,
      });
      expect(result.manifest?.palette).toEqual(
        expect.arrayContaining(["#FF0000", "#0000FF"])
      );
      const png = result.parts.png;
      expect(pngSize(png)).toEqual({ width: 100, height: 50 });
    })
  );

  it.live("declines an SVG it can't read", () =>
    Effect.gen(function* () {
      const result = yield* render("/svg", encode("<svg"));
      expect(result.status).toBe(415);
    })
  );

  it.live("SVG jobs run beside a long job instead of answering busy", () =>
    Effect.gen(function* () {
      const long = yield* Effect.forkChild(
        render("/animation/palette?frames=16", STRIPES),
        { startImmediately: true }
      );
      const results = yield* Effect.replicateEffect(
        render("/svg?edge=64", STRIPES),
        3,
        { concurrency: "unbounded" }
      );
      expect(results.map((result) => result.status)).toEqual([200, 200, 200]);
      yield* Fiber.join(long);
    })
  );

  it.live("decodes a still image's dimensions for the finalize fallback", () =>
    Effect.gen(function* () {
      const drawn = yield* render("/svg?edge=120", STRIPES);
      const png = drawn.parts.png;
      const result = yield* render("/animation/palette?frames=1", png);
      expect(result.status).toBe(200);
      expect(result.manifest?.facts).toMatchObject({ height: 60, width: 120 });

      const corrupt = png.slice(0, Math.floor(png.length / 2));
      const declined = yield* render("/animation/palette?frames=1", corrupt);
      expect(declined.status).toBe(415);
    })
  );
});
