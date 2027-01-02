import { expect, test } from "bun:test";
import { keptScroll } from "@/components/grids/firstLayout";

const at = (kept: unknown) => () => JSON.stringify(kept);
const HERE = "http://localhost:3000/app/";

test("goes back to the position a reload kept", () => {
  expect(keptScroll(at([HERE, 400]), HERE, 0, "reload")).toBe(400);
});

test("stays put on a fresh navigation", () => {
  expect(keptScroll(at([HERE, 400]), HERE, 0, "navigate")).toBeUndefined();
});

test("stays put on another page", () => {
  expect(
    keptScroll(at([HERE, 400]), "http://localhost:3000/app/f/abc", 0, "reload")
  ).toBeUndefined();
});

test("stays put once the page has scrolled itself", () => {
  expect(keptScroll(at([HERE, 400]), HERE, 120, "reload")).toBeUndefined();
});

test("stays put without a position it can use", () => {
  expect(keptScroll(() => null, HERE, 0, "reload")).toBeUndefined();
  expect(keptScroll(() => "not json", HERE, 0, "reload")).toBeUndefined();
  expect(keptScroll(at([HERE]), HERE, 0, "reload")).toBeUndefined();
  expect(keptScroll(at([HERE, 0]), HERE, 0, "reload")).toBeUndefined();
});
