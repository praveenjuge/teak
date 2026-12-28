import { describe, expect, test } from "@teak/shared/testing/effectTest";
import { mapIdOf, versionCode } from "./android-release.ts";
import { refusal } from "./release-assets.ts";

const run = (ref: string, sha = "head") => ({
  ref,
  refName: ref.split("/").at(-1) ?? "",
  refType: ref.startsWith("refs/tags/") ? "tag" : "branch",
  sha,
});

describe("android release", () => {
  test("the version code packs major, minor and patch", () => {
    expect(versionCode("1.0.93")).toBe(1_000_093);
    expect(versionCode("2.13.7")).toBe(2_013_007);
  });

  test("a real release runs only on its tag or current main with the tag", () => {
    const main = { head: "head", containsTag: true };
    expect(
      refusal("1.2.3", run("refs/tags/v1.2.3"), false, main)
    ).toBeUndefined();
    expect(refusal("1.2.3", run("refs/tags/v1.2.4"), false, main)).toBe(
      "Tag v1.2.4 does not match version 1.2.3."
    );
    expect(
      refusal("1.2.3", run("refs/heads/main"), false, main)
    ).toBeUndefined();
    expect(
      refusal("1.2.3", run("refs/heads/main", "old"), false, main)
    ).toContain("current main");
    expect(
      refusal("1.2.3", run("refs/heads/main"), false, {
        head: "head",
        containsTag: false,
      })
    ).toContain("must contain v1.2.3");
    expect(refusal("1.2.3", run("refs/heads/feature"), false, main)).toContain(
      "not refs/heads/feature"
    );
    expect(
      refusal("1.2.3", run("refs/heads/feature"), true, main)
    ).toBeUndefined();
  });

  test("the PostHog map ID comes from posthog-meta.properties", () => {
    expect(mapIdOf("a=b\r\nio.posthog.proguard.mapid=abc-123\r\n")).toBe(
      "abc-123"
    );
    expect(mapIdOf("a=b\n")).toBe("");
  });
});
