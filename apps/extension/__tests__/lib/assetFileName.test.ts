import { describe, expect, test } from "bun:test";
import { checkFileFormat } from "@teak/shared/files/fileFormats";
import { assetFileName } from "../../lib/assetFileName";

const nameOf = (
  assetUrl: string,
  mimeType = "image/png",
  disposition: string | null = null
) => assetFileName({ assetUrl, disposition, mimeType });

describe("the name a downloaded file is saved under", () => {
  test.each([
    ["a plain address", "https://a.example/cat.png", "image/png", "cat.png"],
    [
      "a storage path encoded into one part",
      "https://firebasestorage.googleapis.com/v0/b/app/o/images%2Fcat.png?alt=media",
      "image/png",
      "cat.png",
    ],
    [
      "a whole address inside the address",
      "https://substackcdn.com/image/fetch/f_auto/https%3A%2F%2Fmedia.example%2Fpublic%2Fcat_1000x600.png",
      "image/webp",
      "cat_1000x600.webp",
    ],
    ["a backslash", "https://a.example/a%5Ccat.png", "image/png", "cat.png"],
    [
      "a control character",
      "https://a.example/ca%0At.png",
      "image/png",
      "cat.png",
    ],
    ["broken encoding", "https://a.example/100%.png", "image/png", "100%.png"],
    ["no path", "https://a.example/", "image/png", "download"],
    ["only dots", "https://a.example/%2E%2E%2F", "image/png", "download"],
  ])("reads %s", (_name, url, mimeType, expected) => {
    expect(nameOf(url, mimeType)).toBe(expected);
  });

  test.each([
    ["cat.jpg", "image/webp", "cat.webp"],
    ["cat.jpg", "image/avif", "cat.avif"],
    ["cat.png", "image/jpeg; charset=binary", "cat.jpg"],
    ["cat.gif", "video/mp4", "cat.mp4"],
    ["cat.png", "image/bmp", "cat.bmp"],
    ["cat.gif", "application/mp4", "cat.mp4"],
    ["memo.mp3", "audio/wav", "memo.wav"],
    ["paper.png", "application/pdf", "paper.pdf"],
    ["film.mp4", "video/x-matroska", "film"],
    [".jpg", "image/webp", "download.webp"],
    // Already agree, or say nothing about the type.
    ["cat.jpeg", "image/jpeg", "cat.jpeg"],
    ["cat", "image/webp", "cat"],
    ["cat.jpg", "application/octet-stream", "cat.jpg"],
    ["data.json", "text/plain", "data.json"],
    ["cat.jpg", "image/x-unknown", "cat.jpg"],
  ])("%s served as %s becomes %s", (path, mimeType, expected) => {
    expect(nameOf(`https://a.example/${path}`, mimeType)).toBe(expected);
  });

  test.each([
    ['attachment; filename="from header.png"', "from header.png"],
    [
      "attachment; filename=\"na_ve.png\"; filename*=UTF-8''na%C3%AFve.png",
      "naïve.png",
    ],
    ["attachment; filename*=utf-8'en'caf%C3%A9.png", "café.png"],
    ['attachment; filename="a; b.png"', "a; b.png"],
    [String.raw`attachment; filename="a \"b\".png"`, 'a "b".png'],
    ["inline; filename=token.png; size=3", "token.png"],
    ['attachment; filename="uploads/cat.png"', "cat.png"],
    ['attachment; filename=""', "url.png"],
    ["inline", "url.png"],
  ])("reads the header %s", (disposition, expected) => {
    expect(nameOf("https://a.example/url.png", "image/png", disposition)).toBe(
      expected
    );
  });

  test("shortens a long name to one Teak accepts, keeping its extension", () => {
    for (const [stem, mimeType, extension] of [
      ["a".repeat(400), "image/png", ".png"],
      ["a".repeat(236), "image/webp", ".webp"],
      [encodeURIComponent("😀".repeat(200)), "image/png", ".png"],
    ]) {
      const fileName = nameOf(`https://a.example/${stem}.png`, mimeType);
      expect(fileName).toEndWith(extension);
      expect(fileName.isWellFormed()).toBe(true);
      expect(checkFileFormat({ fileName, mimeType })._tag).toBe("Success");
    }
  });

  test("a long design-tokens name keeps both its extensions", () => {
    const fileName = nameOf(
      `https://a.example/${"a".repeat(400)}.tokens.json`,
      "application/json"
    );
    expect(fileName).toHaveLength(240);
    expect(fileName).toEndWith("a.tokens.json");
  });
});
