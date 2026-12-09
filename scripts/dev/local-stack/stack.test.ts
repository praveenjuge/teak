import { describe, expect, test } from "bun:test";
import { isReusableE2eBuild } from "./stack.ts";

const VARS = { VITE_PUBLIC_TEAK_API_URL: "http://localhost:4102/api" };
const CI = { TEAK_E2E_WEB_PREBUILT: "1" };
const RESTORED = { stamp: JSON.stringify(VARS), hasPreviewConfig: true };

describe("isReusableE2eBuild", () => {
  test("serves a restored build made with the same settings", () => {
    expect(isReusableE2eBuild(VARS, CI, RESTORED)).toBe(true);
  });

  test("rebuilds when vite preview's Worker config redirect is missing", () => {
    expect(
      isReusableE2eBuild(VARS, CI, { ...RESTORED, hasPreviewConfig: false })
    ).toBe(false);
  });

  test("rebuilds a build made with other settings, or none", () => {
    expect(isReusableE2eBuild(VARS, CI, { ...RESTORED, stamp: "{}" })).toBe(
      false
    );
    expect(isReusableE2eBuild(VARS, CI, { ...RESTORED, stamp: null })).toBe(
      false
    );
  });

  test("always rebuilds outside CI", () => {
    expect(isReusableE2eBuild(VARS, {}, RESTORED)).toBe(false);
  });
});
