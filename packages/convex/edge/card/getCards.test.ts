import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { insertTestCard } from "../../__tests__/helpers/cards.test-utils";
import { api } from "../../_generated/api";
import type { NewCard } from "../../card/cardWrites";
import { type Backend, newBackend, signIn } from "../helpers.testUtils";

const FILES_BASE = "https://files.test";

beforeEach(() => {
  vi.stubEnv("FILES_BASE", FILES_BASE);
  vi.stubEnv("FILES_SIGNING_SECRET", "test-secret");
  vi.stubEnv("R2_KEY_PREFIX", "");
});
afterEach(() => vi.unstubAllEnvs());

const gridUrl = (key: string) => `/__images/v1/grid/${encodeURIComponent(key)}`;

const save = (t: Backend, card: Partial<NewCard> & { content: string }) =>
  t.run((ctx) =>
    insertTestCard(ctx, {
      userId: "owner",
      type: "text",
      createdAt: 1,
      updatedAt: 1,
      ...card,
    })
  );

const saveLibrary = async (t: Backend, count: number) => {
  for (let index = 0; index < count; index += 1) {
    await save(t, {
      content: `Card ${index}`,
      createdAt: count - index,
      updatedAt: count - index,
    });
  }
};

const contents = (cards: { content: string }[]) =>
  cards.map((card) => card.content);

describe("getCards", () => {
  test("a signed-out caller gets no cards", async () => {
    const t = newBackend();
    await save(t, { content: "Private note" });
    expect(await t.query(api.card.getCards.getCards, {})).toEqual([]);
  });

  test("returns only the caller's own cards", async () => {
    const t = newBackend();
    await save(t, { content: "Mine" });
    await save(t, { content: "Someone else's", userId: "stranger" });
    const owner = await signIn(t, "owner");
    expect(contents(await owner.query(api.card.getCards.getCards, {}))).toEqual(
      ["Mine"]
    );
  });

  test("returns the newest 50 cards when no limit is given", async () => {
    const t = newBackend();
    await saveLibrary(t, 60);
    const owner = await signIn(t, "owner");
    const cards = await owner.query(api.card.getCards.getCards, {});
    expect(contents(cards)).toEqual(
      Array.from({ length: 50 }, (_, index) => `Card ${index}`)
    );
  });

  test("an oversized limit returns at most 200 cards", async () => {
    const t = newBackend();
    await saveLibrary(t, 210);
    const owner = await signIn(t, "owner");
    const cards = await owner.query(api.card.getCards.getCards, {
      limit: 100_000,
    });
    expect(cards).toHaveLength(200);
  });

  test("a limit below 1 returns the newest card", async () => {
    const t = newBackend();
    await saveLibrary(t, 5);
    const owner = await signIn(t, "owner");
    const cards = await owner.query(api.card.getCards.getCards, { limit: -10 });
    expect(contents(cards)).toEqual(["Card 0"]);
  });

  test("strips the quote marks around a quote card", async () => {
    const t = newBackend();
    await save(t, { content: '"Hello"', type: "quote" });
    const owner = await signIn(t, "owner");
    const [card] = await owner.query(api.card.getCards.getCards, {});
    expect(card?.content).toBe("Hello");
  });

  test("signs a video's file and thumbnail URLs", async () => {
    const t = newBackend();
    const fileKey = "users/owner/cards/c1/file/f1";
    const thumbnailKey = "users/owner/cards/c1/thumbnail/t1";
    await save(t, { content: "Clip", type: "video", fileKey, thumbnailKey });
    const owner = await signIn(t, "owner");
    const [card] = await owner.query(api.card.getCards.getCards, {});
    expect(card?.fileUrl).toContain(`${FILES_BASE}/${fileKey}?`);
    expect(card?.thumbnailUrl).toContain(gridUrl(thumbnailKey));
  });

  test("an image's thumbnail is a grid rendition of the image itself", async () => {
    const t = newBackend();
    const fileKey = "users/owner/cards/c1/file/f1";
    await save(t, { content: "Photo", type: "image", fileKey });
    const owner = await signIn(t, "owner");
    const [card] = await owner.query(api.card.getCards.getCards, {});
    expect(card?.thumbnailUrl).toContain(gridUrl(fileKey));
  });

  test("signs a link's screenshot URL", async () => {
    const t = newBackend();
    const screenshotKey = "users/owner/cards/c1/screenshot/s1";
    await save(t, {
      content: "A page",
      type: "link",
      url: "https://example.com/page",
      metadata: { linkPreview: { screenshotStorageKey: screenshotKey } },
    });
    const owner = await signIn(t, "owner");
    const [card] = await owner.query(api.card.getCards.getCards, {});
    expect(card?.screenshotUrl).toContain(gridUrl(screenshotKey));
  });

  test("uses the link preview image as the card image", async () => {
    const t = newBackend();
    const imageStorageKey = "users/owner/cards/c1/link/img1";
    await save(t, {
      content: "A link",
      type: "link",
      url: "https://example.com",
      metadata: { linkPreview: { imageStorageKey } },
    });
    const owner = await signIn(t, "owner");
    const [card] = await owner.query(api.card.getCards.getCards, {});
    expect(card?.linkPreviewImageUrl).toContain(gridUrl(imageStorageKey));
  });

  test("signs every link preview media item and falls back to its first image", async () => {
    const t = newBackend();
    const imageKey = "users/owner/cards/c1/link/img1";
    const videoKey = "users/owner/cards/c1/link/vid1";
    const posterKey = "users/owner/cards/c1/link/poster1";
    await save(t, {
      content: "A video link",
      type: "link",
      url: "https://example.com/video",
      metadata: {
        linkPreview: {
          media: [
            { type: "image", storageKey: imageKey, updatedAt: 1 },
            {
              type: "video",
              storageKey: videoKey,
              posterStorageKey: posterKey,
              updatedAt: 1,
            },
          ],
        },
      },
    });
    const owner = await signIn(t, "owner");
    const [card] = await owner.query(api.card.getCards.getCards, {});
    expect(card?.linkPreviewImageUrl).toContain(gridUrl(imageKey));
    expect(card?.linkPreviewMedia).toMatchObject([
      { type: "image", url: expect.stringContaining(gridUrl(imageKey)) },
      {
        type: "video",
        url: expect.stringContaining(`${FILES_BASE}/${videoKey}?`),
        posterUrl: expect.stringContaining(gridUrl(posterKey)),
      },
    ]);
  });
});
