import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { JobResult } from "../manifest";
import { unpremultiply } from "../svgDraw";
import { svgJob } from "./svg";

const draw = async (svg: string, edge: number, palette = false) => {
  const dir = await mkdtemp(join(tmpdir(), "svg-job-"));
  try {
    const input = join(dir, "input");
    await writeFile(input, svg);
    return await Effect.runPromise(
      Effect.result(
        svgJob(
          { deadlineEpochMs: Date.now() + 15_000, dir, input },
          { edge, palette }
        )
      )
    );
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};

const success = (result: Awaited<ReturnType<typeof draw>>): JobResult => {
  if (result._tag !== "Success") {
    throw new Error(`expected a drawing, got ${String(result.failure)}`);
  }
  return result.success;
};

const RECT = (width: number, height: number, fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${fill}"/></svg>`;

describe("svg job", () => {
  test("draws within the edge and reports its own dimensions", async () => {
    const result = success(await draw(RECT(1200, 600, "#0000ff"), 512));
    expect(result.extra).toMatchObject({
      height: 256,
      originalHeight: 600,
      originalWidth: 1200,
      width: 512,
    });
    expect(result.extra.palette).toBeUndefined();
    const png = result.parts[0]?.bytes ?? new Uint8Array();
    expect(Array.from(png.subarray(1, 4))).toEqual([0x50, 0x4e, 0x47]);
  });

  test("never draws larger than the SVG itself", async () => {
    const result = success(await draw(RECT(40, 20, "#0000ff"), 512));
    expect(result.extra).toMatchObject({ height: 20, width: 40 });
  });

  test("keeps a thin rule one pixel high", async () => {
    const result = success(await draw(RECT(1200, 4, "#000000"), 64));
    expect(result.extra.height).toBe(1);
  });

  test("with palette, names the colours it drew, half-transparent too", async () => {
    const result = success(
      await draw(
        `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="40" height="40" fill="#ff0000"/><rect x="40" width="40" height="40" fill="#00ff00" fill-opacity="0.75"/></svg>`,
        64,
        true
      )
    );
    expect(result.extra.palette).toEqual(
      expect.arrayContaining(["#FF0000", "#00FF00"])
    );
  });

  test("an SVG resvg can't read is declined as unsupported", async () => {
    const result = await draw("<svg", 64);
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure).toMatchObject({
        code: "unsupported",
        status: 415,
      });
    }
  });

  test("unpremultiply restores straight colour", () => {
    expect(
      Array.from(unpremultiply(new Uint8Array([128, 0, 0, 128, 9, 9, 9, 0])))
    ).toEqual([255, 0, 0, 128, 0, 0, 0, 0]);
  });
});
