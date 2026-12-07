import { describe, expect, test } from "bun:test";
import { resolveLinkCardImage, shownScreenshotUrl } from "../linkCardImage";
import type { CardWithUrls } from "../types";

const SCREENSHOT = "https://files.teakvault.com/cards/screenshot.jpg";
const IMAGE = "https://files.teakvault.com/cards/og.jpg";

const link = (extra: Partial<CardWithUrls> = {}): CardWithUrls => ({
  id: "card_1",
  linkPreviewStatus: "success",
  screenshotSize: { height: 720, width: 1280 },
  screenshotUrl: SCREENSHOT,
  type: "link",
  url: "https://example.com/",
  ...extra,
});

describe("a link whose screenshot shows next to nothing", () => {
  test("uses the text layout instead of a grey tile", () => {
    expect(
      resolveLinkCardImage(link({ screenshotLowDetail: true }), false)
    ).toBeUndefined();
  });

  test("still shows an ordinary page's screenshot", () => {
    expect(
      resolveLinkCardImage(link({ screenshotLowDetail: false }), false)?.src
    ).toBe(SCREENSHOT);
  });

  test("still shows a screenshot it hasn't measured", () => {
    expect(resolveLinkCardImage(link(), false)?.src).toBe(SCREENSHOT);
  });

  test("keeps the page's own image, and drops to text when that fails", () => {
    const card = link({
      linkPreviewImageUrl: IMAGE,
      screenshotLowDetail: true,
    });
    expect(resolveLinkCardImage(card, false)?.src).toBe(IMAGE);
    // useScreenshot: the page's image failed to load.
    expect(resolveLinkCardImage(card, true)).toBeUndefined();
  });

  test("is left out of the side panel too", () => {
    expect(shownScreenshotUrl(link({ screenshotLowDetail: true }))).toBe(
      undefined
    );
    expect(shownScreenshotUrl(link({ screenshotLowDetail: false }))).toBe(
      SCREENSHOT
    );
  });
});
