import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Clock, Effect } from "effect";
import {
  describe,
  expect,
  it,
} from "../../../../../packages/shared/testing/effectTest";
import { unpremultiply } from "../svgDraw";
import { svgJob } from "./svg";

const workDir = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "svg-job-"))),
  (dir) => Effect.promise(() => rm(dir, { force: true, recursive: true }))
);

const draw = Effect.fnUntraced(function* (
  svg: string,
  edge: number,
  palette = false
) {
  const dir = yield* workDir;
  const input = join(dir, "input");
  yield* Effect.promise(() => writeFile(input, svg));
  const now = yield* Clock.currentTimeMillis;
  return yield* svgJob(
    { deadlineEpochMs: now + 15_000, dir, input },
    { edge, palette }
  );
});

const RECT = (width: number, height: number, fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${fill}"/></svg>`;

describe("svg job", () => {
  it.live("draws within the edge and reports its own dimensions", () =>
    Effect.gen(function* () {
      const result = yield* draw(RECT(1200, 600, "#0000ff"), 512);
      expect(result.extra).toMatchObject({
        height: 256,
        originalHeight: 600,
        originalWidth: 1200,
        width: 512,
      });
      expect(result.extra.palette).toBeUndefined();
      const png = result.parts[0]?.bytes ?? new Uint8Array();
      expect(Array.from(png.subarray(1, 4))).toEqual([0x50, 0x4e, 0x47]);
    })
  );

  it.live("never draws larger than the SVG itself", () =>
    Effect.gen(function* () {
      const result = yield* draw(RECT(40, 20, "#0000ff"), 512);
      expect(result.extra).toMatchObject({ height: 20, width: 40 });
    })
  );

  it.live("keeps a thin rule one pixel high", () =>
    Effect.gen(function* () {
      const result = yield* draw(RECT(1200, 4, "#000000"), 64);
      expect(result.extra.height).toBe(1);
    })
  );

  it.live("with palette, names the colours it drew, half-transparent too", () =>
    Effect.gen(function* () {
      const result = yield* draw(
        `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="40" height="40" fill="#ff0000"/><rect x="40" width="40" height="40" fill="#00ff00" fill-opacity="0.75"/></svg>`,
        64,
        true
      );
      expect(result.extra.palette).toEqual(
        expect.arrayContaining(["#FF0000", "#00FF00"])
      );
    })
  );

  it.live("an SVG resvg can't read is declined as unsupported", () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(draw("<svg", 64))).toMatchObject({
        code: "unsupported",
        status: 415,
      });
    })
  );

  it("unpremultiply restores straight colour", () => {
    expect(
      Array.from(unpremultiply(new Uint8Array([128, 0, 0, 128, 9, 9, 9, 0])))
    ).toEqual([255, 0, 0, 128, 0, 0, 0, 0]);
  });
});
