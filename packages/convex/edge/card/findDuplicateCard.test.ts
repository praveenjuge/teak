import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { insertTestCard } from "../../__tests__/helpers/cards.test-utils";
import { api } from "../../_generated/api";
import type { NewCard } from "../../card/cardWrites";
import { type Backend, newBackend, signIn } from "../helpers.testUtils";

const FILES_BASE = "https://files.test";
const URL = "https://example.com/post";

beforeEach(() => {
  vi.stubEnv("FILES_BASE", FILES_BASE);
  vi.stubEnv("FILES_SIGNING_SECRET", "test-secret");
  vi.stubEnv("R2_KEY_PREFIX", "");
});
afterEach(() => vi.unstubAllEnvs());

const gridUrl = (key: string) => `/__images/v1/grid/${encodeURIComponent(key)}`;

const saveLink = (t: Backend, card: Partial<NewCard> = {}) =>
  t.run((ctx) =>
    insertTestCard(ctx, {
      userId: "owner",
      type: "link",
      content: URL,
      url: URL,
      createdAt: 1,
      updatedAt: 1,
      ...card,
    })
  );

const duplicateOf = async (t: Backend, url = URL) =>
  (await signIn(t, "owner")).query(
    api.card.findDuplicateCard.findDuplicateCard,
    { url }
  );

describe("findDuplicateCard", () => {
  test("a signed-out caller gets no duplicate", async () => {
    const t = newBackend();
    await saveLink(t);
    expect(
      await t.query(api.card.findDuplicateCard.findDuplicateCard, { url: URL })
    ).toBeNull();
  });

  test("a link that was never saved has no duplicate", async () => {
    const t = newBackend();
    await saveLink(t);
    expect(await duplicateOf(t, "https://example.com/other")).toBeNull();
  });

  test("another person's card with the same link is not a duplicate", async () => {
    const t = newBackend();
    await saveLink(t, { userId: "stranger" });
    expect(await duplicateOf(t)).toBeNull();
  });

  test("a card in Trash is not a duplicate", async () => {
    const t = newBackend();
    await saveLink(t, { isDeleted: true, deletedAt: 1 });
    expect(await duplicateOf(t)).toBeNull();
  });

  test("returns the saved card with its file and preview URLs signed", async () => {
    const t = newBackend();
    const screenshotKey = "users/owner/cards/c1/screenshot/s1";
    const imageKey = "users/owner/cards/c1/link/i1";
    const id = await saveLink(t, {
      metadata: {
        linkPreview: {
          screenshotStorageKey: screenshotKey,
          imageStorageKey: imageKey,
        },
      },
    });
    const duplicate = await duplicateOf(t);
    expect(duplicate?._id).toBe(id);
    expect(duplicate?.screenshotUrl).toContain(gridUrl(screenshotKey));
    expect(duplicate?.linkPreviewImageUrl).toContain(gridUrl(imageKey));
    expect(duplicate?.linkPreviewMedia).toBeUndefined();
  });

  test("a link with no stored files has no file URLs", async () => {
    const t = newBackend();
    await saveLink(t);
    const duplicate = await duplicateOf(t);
    expect(duplicate).not.toBeNull();
    expect(duplicate?.fileUrl).toBeUndefined();
    expect(duplicate?.thumbnailUrl).toBeUndefined();
    expect(duplicate?.screenshotUrl).toBeUndefined();
  });

  test("a document's file is signed", async () => {
    const t = newBackend();
    const fileKey = "users/owner/cards/c1/file/f1";
    await saveLink(t, { fileKey });
    expect((await duplicateOf(t))?.fileUrl).toContain(
      `${FILES_BASE}/${fileKey}?`
    );
  });
});
