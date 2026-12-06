import { describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost:3000" });

const { scrubFrameIndex } = await import("../GridVideoPreview");

describe("scrubFrameIndex", () => {
  test.each([
    [0, 200, 10, 0],
    [19, 200, 10, 0],
    [20, 200, 10, 1],
    [100, 200, 10, 5],
    [199, 200, 10, 9],
  ])("maps x=%p of %p to frame %p of %p", (x, width, frames, expected) => {
    expect(scrubFrameIndex(x, width, frames)).toBe(expected);
  });

  test("clamps outside the strip", () => {
    expect(scrubFrameIndex(-50, 200, 10)).toBe(0);
    expect(scrubFrameIndex(200, 200, 10)).toBe(9);
    expect(scrubFrameIndex(5000, 200, 10)).toBe(9);
  });

  test("is safe for zero width and degenerate input", () => {
    expect(scrubFrameIndex(10, 0, 10)).toBe(0);
    expect(scrubFrameIndex(Number.NaN, 200, 10)).toBe(0);
    expect(scrubFrameIndex(10, 200, 1)).toBe(0);
    expect(scrubFrameIndex(10, 200, 0)).toBe(0);
  });
});
