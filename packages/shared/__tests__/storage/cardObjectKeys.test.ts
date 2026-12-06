import { describe, expect, test } from "bun:test";
import { cardStorageObjectKeys } from "../../storage/cardObjectKeys";

describe("cardStorageObjectKeys", () => {
  test("lists every R2 key field a card has", () => {
    expect(
      cardStorageObjectKeys({
        fileKey: "file",
        thumbnailKey: "thumbnail",
        scrubKey: "scrub",
        previewKey: "preview",
        documentTextKey: "document-text",
        workflowArtifactKeys: ["artifact"],
        metadata: {
          linkCategory: { rawStorageKey: "category-raw" },
          linkPreview: {
            rawStorageKey: "preview-raw",
            imageStorageKey: "image",
            screenshotStorageKey: "screenshot",
            media: [{ storageKey: "media", posterStorageKey: "poster" }],
          },
        },
        thumbnailOverride: { storageKey: "override" },
        previousThumbnailOverride: { override: { storageKey: "previous" } },
        pageArchive: { storageKey: "archive" },
        pendingPageSnapshotKey: "snapshot",
        article: {
          status: "ready",
          textKey: "article-text",
          imageKeys: ["article-image"],
        },
      }).sort()
    ).toEqual(
      [
        "archive",
        "article-image",
        "article-text",
        "artifact",
        "category-raw",
        "document-text",
        "file",
        "image",
        "media",
        "override",
        "poster",
        "preview",
        "preview-raw",
        "previous",
        "screenshot",
        "scrub",
        "snapshot",
        "thumbnail",
      ].sort()
    );
  });

  test("lists an object two fields share once", () => {
    expect(
      cardStorageObjectKeys({
        article: { imageKeys: [], status: "ready", textKey: "article-text" },
        documentTextKey: "article-text",
        metadata: {
          linkPreview: {
            imageStorageKey: "image",
            media: [{ storageKey: "image" }],
          },
        },
      })
    ).toEqual(["article-text", "image"]);
  });
});
