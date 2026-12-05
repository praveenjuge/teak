import { beforeEach, describe, expect, test } from "bun:test";
import { FREE_TIER_LIMIT } from "@teak/convex/shared/constants";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents, writeV1 } from "../../test/writeCalls";
import * as vault from "../../vault/schema";
import { serveWrite } from "../serve";
import { respondIdempotently } from "./idempotency";

// The `/v1` card writes in a test vault, answered as Convex's public API
// answers them: statuses, error codes, bodies, idempotent replays.

let world: Scenario;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

const createNote = async (content: string) => {
  const answer = await writeV1(world, "createCard", { body: { content } });
  expect(answer.status).toBe(200);
  return answer.body.cardId as string;
};

describe("POST /v1/cards", () => {
  test("answers the saved card with its app link", async () => {
    const answer = await writeV1(world, "createCard", {
      body: {
        content: "https://example.com/book",
        tags: ["e2e"],
        source: "e2e",
      },
    });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      status: "created",
      cardId: expect.any(String),
      appUrl: expect.stringContaining("?card="),
      card: { type: "link", url: "https://example.com/book", tags: ["e2e"] },
    });
    expect(documents(world, vault.cards)[0]?.metadata).toEqual({
      source: "e2e",
    });
  });

  test("refuses what Convex refuses, with its codes", async () => {
    const oversized = await writeV1(world, "createCard", {
      body: { cardType: "text", content: `${"a".repeat(512 * 1024)}b` },
    });
    expect(oversized.status).toBe(400);
    expect(oversized.body.code).toBe("CONTENT_TOO_LARGE");
    const unknown = await writeV1(world, "createCard", {
      body: { content: "x", colour: "red" },
    });
    expect(unknown.body).toEqual({
      code: "INVALID_INPUT",
      error: "Unknown field `colour`",
    });
    // An uploaded file needs the Core Worker (src/background/uploads tests
    // save one); without it the save fails as Convex's does.
    const upload = await writeV1(world, "createCard", {
      body: { fileKey: "k", fileName: "a.png", mimeType: "image/png" },
    });
    expect(upload.status).toBe(500);
    expect(upload.body).toEqual({
      code: "INTERNAL_ERROR",
      error: "Failed to save card",
    });
  });

  test("replays an Idempotency-Key's answer, and refuses its reuse", async () => {
    const body = { content: "once only" };
    const first = await writeV1(world, "createCard", {
      body,
      idempotencyKey: "key-1",
    });
    const again = await writeV1(world, "createCard", {
      body,
      idempotencyKey: "key-1",
    });
    expect(again.body).toEqual(first.body);
    expect(documents(world, vault.cards)).toHaveLength(1);
    const reused = await writeV1(world, "createCard", {
      body: { content: "something else" },
      idempotencyKey: "key-1",
    });
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe("CONFLICT");
  });

  test("answers a body that isn't JSON as Convex does", async () => {
    const answer = await serveWrite(world.writeStores, world.env, {
      kind: "v1",
      body: "{not json",
      cardSource: "api",
      idempotencyKey: null,
      operationId: "createCard",
      params: {},
      teakUserId: TEAK_USER,
      url: "https://api.teakvault.com/v1/cards",
    });
    expect(answer.status).toBe(400);
    expect(JSON.parse(answer.body)).toEqual({
      code: "BAD_REQUEST",
      error: "Invalid JSON body",
    });
  });
});

describe("POST /v1/cards/bulk", () => {
  test("an item over the free limit leaves nothing; the rest land", async () => {
    await world.put("userCardUsage", [
      doc("userCardUsage", {
        userId: TEAK_USER,
        activeCardCount: FREE_TIER_LIMIT - 1,
        isCountExact: true,
        isSaturated: false,
        updatedAt: 1,
      }),
    ]);
    const answer = await writeV1(world, "bulkCards", {
      body: {
        operation: "create",
        items: [{ content: "fits" }, { content: "over the limit" }],
      },
    });
    expect(answer.status).toBe(200);
    expect(answer.body.summary).toEqual({ total: 2, succeeded: 1, failed: 1 });
    expect(answer.body.results[1]).toMatchObject({
      code: "CARD_LIMIT_REACHED",
      status: "error",
    });
    expect(documents(world, vault.cards).map((row) => row.content)).toEqual([
      "fits",
    ]);
    expect(documents(world, vault.cardSearchDocuments)).toHaveLength(1);
  });

  test("refuses `permanent`", async () => {
    const answer = await writeV1(world, "bulkCards", {
      body: { operation: "delete", items: [{ cardId: "x", permanent: true }] },
    });
    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe("INVALID_INPUT");
  });
});

describe("a card's writes", () => {
  test("PATCH edits, archives and files a card, and answers it", async () => {
    const folder = doc("folders", {
      userId: TEAK_USER,
      name: "Reading",
      nameKey: "reading",
      kind: "manual",
      createdAt: 1,
      updatedAt: 1,
    });
    await world.put("folders", [folder]);
    const cardId = await createNote("draft");
    const patched = await writeV1(world, "updateCard", {
      params: { cardId },
      body: {
        metadataTitle: "  Native Mac title  ",
        notes: "updated",
        isArchived: true,
        folderIds: [folder._id],
      },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      metadataTitle: "Native Mac title",
      notes: "updated",
      isArchived: true,
    });
    expect(documents(world, vault.folderCards)).toHaveLength(1);
    const cleared = await writeV1(world, "updateCard", {
      params: { cardId },
      body: { metadataTitle: null },
    });
    expect(cleared.body.metadataTitle).toBeNull();
  });

  test("DELETE trashes, then deletes for good only from Trash", async () => {
    const cardId = await createNote("bye");
    const early = await writeV1(world, "deleteCard", {
      params: { cardId },
      url: "https://api.teakvault.com/v1/cards/x?permanent=true",
    });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe("NOT_IN_TRASH");
    const trashed = await writeV1(world, "deleteCard", { params: { cardId } });
    expect(trashed).toMatchObject({ status: 204, body: null });
    const restored = await writeV1(world, "restoreCard", {
      params: { cardId },
    });
    expect(restored.status).toBe(204);
    await writeV1(world, "deleteCard", { params: { cardId } });
    const gone = await writeV1(world, "deleteCard", {
      params: { cardId },
      url: "https://api.teakvault.com/v1/cards/x?permanent=true",
    });
    expect(gone.status).toBe(204);
    expect(documents(world, vault.cards)).toEqual([]);
  });

  test("done applies to links only, and repeats change nothing", async () => {
    const note = await createNote("plain note");
    const refused = await writeV1(world, "markCardDone", {
      params: { cardId: note },
    });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("TYPE_MISMATCH");
    const link = await createNote("https://example.com/done");
    const done = await writeV1(world, "markCardDone", {
      params: { cardId: link },
    });
    const again = await writeV1(world, "markCardDone", {
      params: { cardId: link },
    });
    expect(again.body.completedAt).toBe(done.body.completedAt);
    const undone = await writeV1(world, "unmarkCardDone", {
      params: { cardId: link },
    });
    expect(undone.body.completedAt).toBeNull();
  });

  test("pins to the cap with the API's 400, and reorders", async () => {
    const ids: string[] = [];
    for (let index = 0; index < 13; index += 1) {
      ids.push(await createNote(`pin ${index}`));
    }
    for (const cardId of ids.slice(0, 12)) {
      const pinned = await writeV1(world, "setCardPinned", {
        params: { cardId },
        body: { isPinned: true },
      });
      expect(pinned.body.isPinned).toBe(true);
    }
    const refused = await writeV1(world, "setCardPinned", {
      params: { cardId: ids[12] as string },
      body: { isPinned: true },
    });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("PIN_LIMIT_REACHED");
    const order = ids.slice(0, 12);
    const reordered = await writeV1(world, "reorderPinnedCards", {
      body: { cardIds: order },
    });
    expect(reordered.body.items.map((item: { id: string }) => item.id)).toEqual(
      order
    );
    const mismatch = await writeV1(world, "reorderPinnedCards", {
      body: { cardIds: order.slice(1) },
    });
    expect(mismatch.status).toBe(400);
  });

  test("a favorite is set, and an unknown card is not found", async () => {
    const cardId = await createNote("liked");
    const favorite = await writeV1(world, "setCardFavorite", {
      params: { cardId },
      body: { isFavorited: true },
    });
    expect(favorite.body.isFavorited).toBe(true);
    const missing = await writeV1(world, "setCardFavorite", {
      params: { cardId: "not-a-card" },
      body: { isFavorited: true },
    });
    expect(missing.status).toBe(404);
  });
});

describe("Idempotency-Key after a failure", () => {
  const args = (idempotencyKey: string) => ({
    idempotencyKey,
    operation: "createCard" as const,
    requestBody: { content: "x" },
    userId: TEAK_USER,
  });

  test("a failure before the write commits frees the key for a retry", async () => {
    await expect(
      respondIdempotently(world.stores.global, args("before"), () =>
        Promise.reject(new Error("refused"))
      )
    ).rejects.toThrow("refused");
    const retry = await respondIdempotently(
      world.stores.global,
      args("before"),
      () => Promise.resolve({ ok: true })
    );
    expect(retry).toEqual({ status: 200, body: { ok: true } });
  });

  test("a failure after the write committed keeps the key, so a retry can't save twice", async () => {
    await expect(
      respondIdempotently(world.stores.global, args("after"), (committed) => {
        committed();
        return Promise.reject(new Error("answer failed"));
      })
    ).rejects.toThrow("answer failed");
    let ran = false;
    const retry = await respondIdempotently(
      world.stores.global,
      args("after"),
      () => {
        ran = true;
        return Promise.resolve({ ok: true });
      }
    );
    expect(ran).toBe(false);
    expect(retry.status).toBe(409);
    expect(retry.body).toMatchObject({ code: "IN_PROGRESS" });
  });
});
