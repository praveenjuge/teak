import { beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { FREE_TIER_LIMIT } from "@teak/convex/shared/constants";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents, searchHits, writeApp } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { VaultDocs } from "./store";

// The app API's card mutations in a test vault, and what each keeps in step
// with the card in the same transaction, as Convex's `onCardChanged` and its
// scheduled follow-ups leave it: search rows and their FTS5 index, tag rows,
// tag counts and the summary, folder rows and counts, card links, the
// embedding ledger, the free plan's count and the outbox.

let world: Scenario;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

const create = async (args: Record<string, unknown>) => {
  const answer = await writeApp(world, "cards:createCard", args);
  expect(answer.status).toBe(200);
  return answer.body as string;
};

const edit = (cardId: string, field: string, value?: unknown, extra = {}) =>
  writeApp(world, "cards:updateCardField", { cardId, field, value, ...extra });

const card = (id: string) =>
  documents(world, vault.cards).find((row) => row._id === id);

const tagCounts = () =>
  Object.fromEntries(
    documents(world, vault.userTagCounts).map((row) => [row.tag, row.count])
  );

const summary = () => documents(world, vault.userTagSummaries)[0]?.items;

const runs = (cardId: string) =>
  documents(world, vault.workflowDispatches).filter(
    (row) => row.kind === "cardProcessing" && row.cardId === cardId
  );

const usage = () =>
  documents(world, vault.userCardUsageShards).reduce(
    (sum, row) => sum + row.activeCardCount,
    0
  );

describe("creating a card", () => {
  test("stores it with its search row, tags, counts, summary and outbox rows", async () => {
    const id = await create({
      content: "Citrus tart recipe",
      tags: ["Baking", "food"],
    });
    expect(card(id)).toMatchObject({
      content: "Citrus tart recipe",
      type: "text",
      tags: ["Baking", "food"],
      aiPending: true,
      processingRev: 1,
    });
    expect(searchHits(world, "citrus")).toEqual([id]);
    expect(
      documents(world, vault.cardSearchTags).map((row) => [
        row.tag,
        row.label,
        row.isCounted,
      ])
    ).toEqual([
      ["baking", "Baking", true],
      ["food", "food", true],
    ]);
    expect(tagCounts()).toEqual({ baking: 1, food: 1 });
    expect(summary()).toEqual([
      { name: "baking", count: 1, label: "Baking" },
      { name: "food", count: 1 },
    ]);
    expect(documents(world, vault.tagCountDeltas)).toEqual([]);
    expect(runs(id)).toMatchObject([
      { state: "pending", rev: 1, params: { cardId: id, rev: 1 } },
    ]);
    expect(
      documents(world, vault.workflowDispatches).find(
        (row) => row.kind === "analyticsEvent"
      )?.params
    ).toMatchObject({
      event: "card_created",
      properties: { card_type: "text" },
    });
    expect(documents(world, vault.cardEmbeddings)).toMatchObject([
      { cardId: id, dueAt: expect.any(Number) },
    ]);
    expect(usage()).toBe(1);
  });

  test("reports or restores the link's card in Trash, as the caller asks", async () => {
    const id = await create({ content: "https://example.com/gone" });
    await edit(id, "delete");
    expect(usage()).toBe(0);
    const reported = await writeApp(world, "cards:createCardWithOutcome", {
      content: "https://example.com/gone",
      trashedDuplicate: "report",
    });
    expect(reported.body).toEqual({ cardId: id, outcome: "inTrash" });
    const restored = await writeApp(world, "cards:createCardWithOutcome", {
      content: "https://example.com/gone",
      trashedDuplicate: "restore",
    });
    expect(restored.body).toEqual({
      cardId: id,
      outcome: "resaved",
      wasTrashed: true,
    });
    expect(card(id)?.isDeleted).toBeUndefined();
    expect(usage()).toBe(1);
  });

  test("refuses a free account at its card limit and leaves nothing behind", async () => {
    await world.put("userCardUsage", [
      doc("userCardUsage", {
        userId: TEAK_USER,
        activeCardCount: FREE_TIER_LIMIT,
        isCountExact: true,
        isSaturated: true,
        updatedAt: 1,
      }),
    ]);
    const refused = await writeApp(world, "cards:createCard", {
      content: "one more",
    });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("CARD_LIMIT_REACHED");
    expect(documents(world, vault.cards)).toEqual([]);
    expect(documents(world, vault.workflowDispatches)).toEqual([]);
  });

  test("spends the creation limit: the 31st save in a minute is refused", async () => {
    // The bucket refills a token every 2 s; a frozen clock keeps the saves in
    // one instant however slowly the machine runs them.
    setSystemTime(new Date(Date.now()));
    try {
      for (let index = 0; index < 30; index += 1) {
        await create({ content: `note ${index}` });
      }
      const refused = await writeApp(world, "cards:createCard", {
        content: "too many",
      });
      expect(refused.status).toBe(429);
      expect(refused.body.code).toBe("RATE_LIMITED");
      expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    } finally {
      setSystemTime();
    }
  });
});

describe("editing a card", () => {
  test("new content re-indexes it and queues a refresh a minute per card", async () => {
    const id = await create({ content: "first draft" });
    await edit(id, "content", "lemon curd");
    expect(searchHits(world, "lemon")).toEqual([id]);
    expect(searchHits(world, "draft")).toEqual([]);
    expect(runs(id).map((run) => run.rev)).toEqual([1, 2]);
    expect(runs(id)[1]).toMatchObject({ reset: true });
    // The next refresh is reserved a minute out; one after that rides on it.
    await edit(id, "content", "lime curd");
    const [, now, reserved] = runs(id);
    expect(reserved?.notBefore).toBeGreaterThan((now?.notBefore ?? 0) + 59_000);
    await edit(id, "content", "orange curd");
    expect(runs(id)).toHaveLength(3);
    expect(card(id)?.content).toBe("orange curd");
  });

  test("a tag edit moves rows and counts; a casing-only edit relabels", async () => {
    const one = await create({ content: "one", tags: ["Travel"] });
    await create({ content: "two", tags: ["travel", "food"] });
    expect(tagCounts()).toEqual({ travel: 2, food: 1 });
    await edit(one, "tags", ["Food"]);
    expect(tagCounts()).toEqual({ travel: 1, food: 2 });
    await edit(one, "tags", ["FOOD"]);
    const row = documents(world, vault.cardSearchTags).find(
      (tag) => tag.cardId === one
    );
    expect(row).toMatchObject({ tag: "food", label: "FOOD" });
    expect(summary()).toContainEqual({ name: "food", count: 2, label: "FOOD" });
  });

  test("moves a card to Trash and back, with its counts", async () => {
    const id = await create({ content: "tidy", tags: ["home"] });
    await writeApp(world, "cards:setCardPinned", { cardId: id, pinned: true });
    await edit(id, "delete");
    expect(card(id)).toMatchObject({
      isDeleted: true,
      deletedAt: expect.any(Number),
    });
    expect(card(id)?.pinPosition).toBeUndefined();
    expect(tagCounts()).toEqual({});
    expect(usage()).toBe(0);
    await edit(id, "restore");
    expect(card(id)?.isDeleted).toBeUndefined();
    expect(tagCounts()).toEqual({ home: 1 });
    expect(usage()).toBe(1);
  });
});

describe("deleting for good", () => {
  test("takes the card's rows with it and leaves a tombstone", async () => {
    const id = await create({ content: "gone soon", tags: ["x"] });
    // Embedded once, so its vector has to go too.
    const [ledger] = documents(world, vault.cardEmbeddings);
    new VaultDocs(world.writeStores.vault).patch(
      vault.cardEmbeddings,
      ledger?._id,
      { shard: 1, hash: "h", dueAt: undefined }
    );
    const answer = await writeApp(world, "cards:permanentDeleteCard", { id });
    expect(answer.body).toBeNull();
    expect(documents(world, vault.cards)).toEqual([]);
    expect(documents(world, vault.cardSearchDocuments)).toEqual([]);
    expect(searchHits(world, "soon")).toEqual([]);
    expect(documents(world, vault.cardSearchTags)).toEqual([]);
    expect(documents(world, vault.cardSearchTagSyncStates)).toEqual([]);
    expect(tagCounts()).toEqual({});
    expect(documents(world, vault.cardTombstones)).toMatchObject([
      { cardId: id },
    ]);
    // The vector's row stays until the embedding job deletes the vector.
    const embeddings = documents(world, vault.cardEmbeddings);
    expect(embeddings.filter((row) => row.pendingVectorDeleteAt)).toHaveLength(
      1
    );
    expect(usage()).toBe(0);
  });

  test("empties Trash, three times a minute", async () => {
    const ids = [
      await create({ content: "a" }),
      await create({ content: "b" }),
      await create({ content: "c" }),
    ];
    for (const id of ids.slice(0, 2)) {
      await edit(id, "delete");
    }
    const emptied = await writeApp(world, "cards:emptyTrash");
    expect(emptied.body).toEqual({ count: 2, more: false });
    expect(documents(world, vault.cards).map((row) => row._id)).toEqual([
      ids[2],
    ]);
    await writeApp(world, "cards:emptyTrash");
    await writeApp(world, "cards:emptyTrash");
    const limited = await writeApp(world, "cards:emptyTrash");
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("RATE_LIMITED");
  });
});

describe("bulk actions", () => {
  test("changes each card in a savepoint, and reports the ones that fail", async () => {
    const one = await create({ content: "one" });
    const two = await create({ content: "two", tags: ["keep"] });
    const missing = "m".repeat(32);
    const answer = await writeApp(world, "cards:bulkUpdateCards", {
      cardIds: [one, two, missing],
      action: "addTags",
      tags: ["Shared"],
    });
    expect(answer.body).toEqual({
      updatedIds: [one, two],
      failedIds: [missing],
      failures: [{ cardId: missing, code: "NOT_FOUND" }],
    });
    expect(tagCounts()).toEqual({ keep: 1, shared: 2 });
    await writeApp(world, "cards:bulkUpdateCards", {
      cardIds: [one, two],
      action: "delete",
    });
    expect(tagCounts()).toEqual({});
    expect(usage()).toBe(0);
  });
});
