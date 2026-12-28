import { expect, test } from "bun:test";
import { isAppPath } from "../appPath";

test("tells the app's paths from the site's", () => {
  expect(isAppPath("/app")).toBe(true);
  expect(isAppPath("/app/")).toBe(true);
  expect(isAppPath("/app/settings")).toBe(true);
  expect(isAppPath("/apps")).toBe(false);
  expect(isAppPath("/application")).toBe(false);
  expect(isAppPath("/")).toBe(false);
  expect(isAppPath("/docs/app")).toBe(false);
});
