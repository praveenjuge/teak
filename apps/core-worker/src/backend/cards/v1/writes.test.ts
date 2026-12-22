import { beforeEach, describe, expect, test } from "bun:test";
import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import { Effect } from "effect";
import {
  putActiveCards,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents, writeV1 } from "../../test/writeCalls";
import * as vault from "../../vault/schema";
import { serveWrite } from "../../writes/serve";
import { idempotently } from "./idempotency";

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
  test("refuses invalid input with its error codes", async () => {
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

  test("answers a body that isn't JSON with a 400", async () => {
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
    await putActiveCards(world, FREE_TIER_LIMIT - 1);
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
    expect(
      documents(world, vault.cards)
        .map((row) => row.content)
        .filter((content) => !content.startsWith("card "))
    ).toEqual(["fits"]);
    expect(documents(world, vault.cardSearchDocuments)).toHaveLength(1);
  });

  test("a mistyped id is a card that isn't found, like on the single-card routes", async () => {
    const cardId = await createNote("kept");
    for (const operation of ["delete", "restore", "archive", "update"]) {
      const answer = await writeV1(world, "bulkCards", {
        body: {
          operation,
          items: [
            { cardId: "nope", content: "x" },
            { cardId, content: "x" },
          ],
        },
      });
      expect(answer.status).toBe(200);
      expect(answer.body.results).toEqual([
        {
          code: "NOT_FOUND",
          error: "Card not found",
          index: 0,
          status: "error",
        },
        { cardId, index: 1, status: "success" },
      ]);
    }
    const missing = await writeV1(world, "bulkCards", {
      body: { operation: "archive", items: [{ cardId: "" }] },
    });
    expect(missing.body.results[0]).toMatchObject({ code: "INVALID_INPUT" });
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
      Effect.runPromise(
        idempotently(world.stores.global, args("before"), () =>
          Effect.fail(new Error("refused"))
        )
      )
    ).rejects.toThrow("refused");
    const retry = await Effect.runPromise(
      idempotently(world.stores.global, args("before"), () =>
        Effect.succeed({ ok: true })
      )
    );
    expect(retry).toEqual({ status: 200, body: { ok: true } });
  });

  test("a failure after the write committed keeps the key, so a retry can't save twice", async () => {
    await expect(
      Effect.runPromise(
        idempotently(world.stores.global, args("after"), (committed) => {
          committed();
          return Effect.fail(new Error("answer failed"));
        })
      )
    ).rejects.toThrow("answer failed");
    let ran = false;
    const retry = await Effect.runPromise(
      idempotently(world.stores.global, args("after"), () => {
        ran = true;
        return Effect.succeed({ ok: true });
      })
    );
    expect(ran).toBe(false);
    expect(retry.status).toBe(409);
    expect(retry.body).toMatchObject({ code: "IN_PROGRESS" });
  });
});
