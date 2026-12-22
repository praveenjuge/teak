import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import { nextAppleBuildNumber } from "./apple-build-number.ts";

const builds = (...versions: string[]) => ({
  data: versions.map((version) => ({ attributes: { version } })),
});

describe("Apple build-number allocation", () => {
  test("starts at one when the app has no builds", () => {
    expect(Result.getOrThrow(nextAppleBuildNumber(builds()))).toBe("1");
  });

  test("increments the maximum positive integer deterministically", () => {
    expect(
      Result.getOrThrow(nextAppleBuildNumber(builds("63", "9", "64", "12")))
    ).toBe("65");
  });

  test("shares one counter across platform histories", () => {
    expect(
      Result.getOrThrow(nextAppleBuildNumber(builds("89", "12"), builds()))
    ).toBe("90");
    expect(
      Result.getOrThrow(nextAppleBuildNumber(builds("89"), builds("93", "91")))
    ).toBe("94");
  });

  test("fails closed for missing or non-integer history", () => {
    expect(() => Result.getOrThrow(nextAppleBuildNumber({}))).toThrow(
      "Expected an App Store Connect builds response"
    );
    expect(() =>
      Result.getOrThrow(nextAppleBuildNumber(builds("89"), {}))
    ).toThrow("Expected an App Store Connect builds response");
    expect(() =>
      Result.getOrThrow(nextAppleBuildNumber(builds("63", "1.2.3")))
    ).toThrow("Unsafe App Store build number: 1.2.3");
  });
});
