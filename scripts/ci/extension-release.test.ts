import { describe, expect, test } from "@teak/shared/testing/effectTest";
import { amoAlreadyHas, releaseZipName } from "./extension-release.ts";

describe("extension release", () => {
  test("release zips are named by version and kind", () => {
    expect(releaseZipName("1.2.3", "chrome")).toBe(
      "teak-extension-1.2.3-chrome.zip"
    );
    expect(releaseZipName("1.2.3", "sources")).toBe(
      "teak-extension-1.2.3-sources.zip"
    );
  });

  test("an AMO upload of a version it already has passes", () => {
    expect(amoAlreadyHas("WebExtError: Version 1.2.3 already exists")).toBe(
      true
    );
    expect(amoAlreadyHas("Request failed: 401")).toBe(false);
  });
});
