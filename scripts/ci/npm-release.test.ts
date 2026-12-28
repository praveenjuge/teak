import { describe, expect, test } from "@teak/shared/testing/effectTest";
import { privateKeyOf, releaseVersionOf } from "./npm-release.ts";

describe("npm release", () => {
  test("a v* tag names the version; a dry run off a tag uses the root's", () => {
    expect(
      releaseVersionOf({ type: "tag", name: "v1.2.3" }, false, "1.0.0")
    ).toBe("1.2.3");
    expect(
      releaseVersionOf({ type: "branch", name: "main" }, true, "1.0.0")
    ).toBe("1.0.0");
    expect(
      releaseVersionOf({ type: "branch", name: "main" }, false, "1.0.0")
    ).toBeUndefined();
    expect(
      releaseVersionOf({ type: "tag", name: "x1" }, false, "1.0.0")
    ).toBeUndefined();
  });

  test("the registry key drops the whitespace a stored secret picks up", () => {
    expect(privateKeyOf(" ab cd\n")).toBe("abcd");
  });
});
