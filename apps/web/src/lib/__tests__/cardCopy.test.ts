import { describe, expect, mock, test } from "bun:test";
import { Effect } from "effect";
import { cardCopyKind, cardCopyText, resolveImageCopyUrl } from "../cardCopy";

describe("what a card copies", () => {
  test.each([
    [{ type: "image", mimeType: "image/png" }, "image"],
    [
      {
        type: "image",
        mimeType: "image/png",
        url: "https://a.com/p",
      },
      "image",
    ],
    [{ type: "image", mimeType: "image/svg+xml" }, null],
    [
      {
        type: "image",
        mimeType: "image/svg+xml",
        url: "https://a.com/logo.svg",
      },
      "link",
    ],
    [{ type: "link", url: "https://a.com" }, "link"],
    [{ type: "document", url: "https://arxiv.org/pdf/1" }, "link"],
    [{ type: "text", content: "Note" }, "text"],
    [{ type: "quote", content: "Be curious." }, "text"],
    [{ type: "palette" }, null],
    [{ type: "text", content: "Note", isDeleted: true }, null],
  ])("%o copies %p", (card, kind) => {
    expect(cardCopyKind(card)).toBe(kind);
  });

  test("a note copies its card links as titles, and the text being edited", () => {
    const note = { content: "Old", type: "text" };
    expect(cardCopyText(note)).toBe("Old");
    expect(
      cardCopyText(note, "See [[Reading list|teak:k17abc123def456gh]]")
    ).toBe("See Reading list");
  });

  test("a link copies its address, and an image no text", () => {
    expect(cardCopyText({ type: "link", url: "https://a.com/x" })).toBe(
      "https://a.com/x"
    );
    expect(cardCopyText({ type: "image", mimeType: "image/png" })).toBe("");
  });
});

const runCopyUrl = (
  options: Parameters<typeof resolveImageCopyUrl<unknown>>[0]
) => Effect.runPromise(resolveImageCopyUrl(options));

describe("resolveImageCopyUrl", () => {
  test("asks for the original image URL only when copying", async () => {
    const fileUrl = mock((_cardId: string) =>
      Effect.succeed("https://files.teakvault.com/original.jpg")
    );
    await expect(
      runCopyUrl({
        cardId: "card_123",
        fallbackUrl: "https://files.teakvault.com/grid.jpg",
        fileUrl,
        saved: true,
      })
    ).resolves.toBe("https://files.teakvault.com/original.jpg");
    expect(fileUrl).toHaveBeenCalledWith("card_123");
  });

  test("does not substitute a preview if reading the original URL fails", async () => {
    await expect(
      runCopyUrl({
        cardId: "card_123",
        fallbackUrl: "https://files.teakvault.com/grid.jpg",
        fileUrl: () => Effect.fail(new Error("refresh failed")),
        saved: true,
      })
    ).rejects.toThrow("refresh failed");
  });

  test("copies the image on screen for a card not saved yet", async () => {
    const fileUrl = mock((_cardId: string) => Effect.succeed(null));
    await expect(
      runCopyUrl({
        cardId: "8f2c3a1e-1111-4222-8333-444455556666",
        fallbackUrl: "blob:local-image",
        fileUrl,
        saved: false,
      })
    ).resolves.toBe("blob:local-image");
    expect(fileUrl).not.toHaveBeenCalled();
  });
});
