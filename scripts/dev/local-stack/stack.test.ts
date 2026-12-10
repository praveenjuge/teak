import { describe, expect, test } from "bun:test";
import { isReusableE2eBuild } from "./stack.ts";

const VARS = { VITE_PUBLIC_TEAK_API_URL: "http://localhost:4102/api" };
const CI = { TEAK_E2E_WEB_PREBUILT: "1" };
const STAMP = JSON.stringify(VARS);

describe("isReusableE2eBuild", () => {
  test("serves a restored build made with the same settings", () => {
    expect(isReusableE2eBuild(VARS, CI, STAMP)).toBe(true);
  });

  test("rebuilds a build made with other settings, or none", () => {
    expect(isReusableE2eBuild(VARS, CI, "{}")).toBe(false);
    expect(isReusableE2eBuild(VARS, CI, null)).toBe(false);
  });

  test("always rebuilds outside CI", () => {
    expect(isReusableE2eBuild(VARS, {}, STAMP)).toBe(false);
  });
});
