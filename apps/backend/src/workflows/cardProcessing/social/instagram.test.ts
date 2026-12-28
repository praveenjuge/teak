import { describe, expect, it } from "bun:test";
import {
  extractInstagramPostCode,
  isInstagramHostname,
  normalizeInstagramExtractedMedia,
} from "./instagram";

const POST = "https://www.instagram.com/p/DBY4WfSxA0a/";

describe("Instagram URLs", () => {
  it.each([
    ["instagram.com", true],
    ["help.instagram.com", true],
    ["myinstagram.com", false],
    ["instagram.com.example.com", false],
    ["", false],
  ])("%p is Instagram: %p", (hostname, expected) => {
    expect(isInstagramHostname(hostname)).toBe(expected);
  });

  it.each([
    [POST, "DBY4WfSxA0a"],
    ["https://www.instagram.com/reel/Cr9Lx2xJ0Ab/", "Cr9Lx2xJ0Ab"],
    ["https://www.instagram.com/teakvault/", undefined],
  ])("%s has post code %p", (url, code) => {
    expect(extractInstagramPostCode(url)).toBe(code);
  });
});

describe("normalizeInstagramExtractedMedia", () => {
  it("drops duplicates and cleans the content type", () => {
    const one = {
      height: 1350,
      type: "image",
      url: "https://cdninstagram.com/media/one.jpg",
      width: 1080,
    };
    expect(
      normalizeInstagramExtractedMedia(POST, [
        { ...one, contentType: "image/jpeg; charset=utf-8" },
        one,
      ])
    ).toEqual([{ ...one, contentType: "image/jpeg" }]);
  });

  it("infers media types and ignores invalid items", () => {
    const result = normalizeInstagramExtractedMedia(POST, [
      {
        height: 1080,
        url: "https://cdninstagram.com/media/one.webp",
        width: 1080,
      },
      { url: "javascript:alert(1)" },
      {
        contentType: "video/mp4",
        posterUrl: "https://cdninstagram.com/media/reel.jpg",
        url: "https://cdninstagram.com/media/reel.mp4",
      },
    ]);

    expect(result).toEqual([
      {
        contentType: undefined,
        height: 1080,
        type: "image",
        url: "https://cdninstagram.com/media/one.webp",
        width: 1080,
      },
      {
        contentType: "video/mp4",
        height: undefined,
        posterContentType: "image/jpeg",
        posterHeight: undefined,
        posterUrl: "https://cdninstagram.com/media/reel.jpg",
        posterWidth: undefined,
        type: "video",
        url: "https://cdninstagram.com/media/reel.mp4",
        width: undefined,
      },
    ]);
  });

  it("returns undefined when no valid media is present", () => {
    expect(
      normalizeInstagramExtractedMedia(POST, [
        { url: "mailto:test@example.com" },
      ])
    ).toBeUndefined();
  });
});
