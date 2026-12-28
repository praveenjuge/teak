import { describe, expect, it } from "bun:test";
import { extractUrlFromContent } from "../../utils/linkDetection";
import { loadFixture } from "../loadFixture.test-utils";

const { extract } = loadFixture<{
  extract: { cleanedContent: string; content: string; url: string | null }[];
}>("linkDetection");

describe("extractUrlFromContent", () => {
  it.each(extract)("%#: $content", ({ content, url, cleanedContent }) => {
    expect(extractUrlFromContent(content)).toEqual(
      url === null ? { cleanedContent } : { url, cleanedContent }
    );
  });
});

describe("extractUrlFromContent around text", () => {
  it.each([
    [
      "trims a standalone URL",
      "  https://example.com  ",
      { url: "https://example.com", cleanedContent: "https://example.com" },
    ],
    [
      "finds a URL inside text and keeps the text",
      "Check this https://example.com/page now",
      {
        url: "https://example.com/page",
        cleanedContent: "Check this https://example.com/page now",
      },
    ],
    [
      "keeps a URL ending in a bracket",
      "https://example.com/[",
      { url: "https://example.com/[", cleanedContent: "https://example.com/[" },
    ],
  ])("%s", (_label, content, expected) => {
    expect(extractUrlFromContent(content)).toEqual(expected);
  });
});
