import { expect, test } from "bun:test";
import { gridImageSrcSet, requestedImageWidth } from "../../files/images";

const grid = "https://files.teakvault.com/__images/v1/grid/a/b.png?exp=1&sig=x";

test("a grid image link offers its narrower widths", () => {
  expect(gridImageSrcSet(grid)).toBe(
    `${grid}&w=256 256w, ${grid}&w=384 384w, ${grid} 512w`
  );
});

test("other links get no srcset", () => {
  expect(gridImageSrcSet(undefined)).toBeUndefined();
  expect(gridImageSrcSet("https://example.com/a.png")).toBeUndefined();
  expect(gridImageSrcSet(grid.replace("/grid/", "/detail/"))).toBeUndefined();
  expect(gridImageSrcSet(`${grid}&w=256`)).toBeUndefined();
});

test("only grid images serve the listed widths", () => {
  expect(requestedImageWidth("grid", null)).toBeUndefined();
  expect(requestedImageWidth("grid", "256")).toBe(256);
  expect(requestedImageWidth("grid", "384")).toBe(384);
  expect(requestedImageWidth("grid", "300")).toBeNull();
  expect(requestedImageWidth("grid", "")).toBeNull();
  expect(requestedImageWidth("detail", "384")).toBeNull();
});
