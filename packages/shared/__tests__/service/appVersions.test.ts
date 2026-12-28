import { describe, expect, test } from "bun:test";
import { isAppVersionBelow, parseAppVersion } from "../../service/appVersions";
import { loadFixture } from "../loadFixture.test-utils";

const { below } = loadFixture<{
  below: { below: boolean; current: string; minimum: string }[];
}>("appVersions");

describe("isAppVersionBelow", () => {
  test.each(below)("$current against $minimum → $below", (row) => {
    expect(isAppVersionBelow(row.current, row.minimum)).toBe(row.below);
  });
});

describe("parseAppVersion", () => {
  test("reads up to four numeric parts", () => {
    expect(parseAppVersion("1.0.97")).toEqual([1, 0, 97]);
    expect(parseAppVersion("3")).toEqual([3]);
    expect(parseAppVersion("1.2.3.4")).toEqual([1, 2, 3, 4]);
    expect(parseAppVersion("1.2.3.4.5")).toBeNull();
    expect(parseAppVersion("v1.0.0")).toBeNull();
  });
});
