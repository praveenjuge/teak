import { beforeAll, describe, expect, test } from "bun:test";
import { getDocumentSize, type Value } from "convex/values";
import { callApp, callV1 } from "../../test/readCalls";
import {
  doc,
  OTHER_USER,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { listTags } from "./tags";

// The library's reads against a seeded vault: what each answers, and the
// signed-out and not-found answers Convex gives.

let world: Scenario;
const HOUR = 60 * 60 * 1000;

const folder = (fields: Record<string, unknown>) =>
  doc("folders", {
    userId: TEAK_USER,
    kind: "manual",
    createdAt: 1000,
    updatedAt: 1000,
    ...fields,
    nameKey: String(fields.name).toLowerCase(),
  });

const reading = folder({ name: "reading", createdAt: 3000 });
const archive = folder({
  name: "Archive",
  createdAt: 2000,
  color: "pink",
  autoTags: ["kept"],
  autoFileQuery: "type:link",
  autoFilePaused: true,
});
const smart = folder({ name: "Links", kind: "smart", query: "type:link" });
const leaving = folder({ name: "Being deleted", deletingAt: 5000 });

const card = (fields: Record<string, unknown>) =>
  doc("cards", {
    userId: TEAK_USER,
    type: "text",
    createdAt: 1000,
    updatedAt: 1000,
    savedAt: 1000,
    ...fields,
  });

const citrus = card({ content: "Citrus tart recipe", savedAt: 3000 });
const linked = card({
  content: "https://example.com/citrus",
  type: "link",
  url: "https://example.com/citrus",
  savedAt: 2000,
  isFavorited: true,
  hasHighlights: true,
});
const archived = card({
  content: "Archived citrus",
  isArchived: true,
  savedAt: 1500,
  tags: ["citrus"],
});
const trashed = card({ content: "Citrus in the bin", isDeleted: true });
const theirs = card({
  userId: OTHER_USER,
  content: "Someone else's notes",
  hasHighlights: true,
});

const highlight = (fields: Record<string, unknown>) =>
  doc("highlights", {
    userId: TEAK_USER,
    cardId: linked._id,
    source: "reader",
    updatedAt: 1,
    ...fields,
  });

const run = doc("folderRuleRuns", {
  userId: TEAK_USER,
  folderId: archive._id,
  status: "done",
  phase: "file",
  filedCount: 2,
  taggedCount: 3,
  createdAt: 1000,
  updatedAt: 1000,
  completedAt: 1500,
  expiresAt: Date.now() + HOUR,
});

const tagRow = (tag: string, fields: Record<string, unknown> = {}) =>
  doc("cardSearchTags", {
    userId: TEAK_USER,
    cardId: citrus._id,
    tag,
    type: "text",
    cardCreatedAt: 1,
    cardSavedAt: 1,
    sourceUpdatedAt: 1,
    syncGeneration: 1,
    ...fields,
  });

beforeAll(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  await world.put("folders", [reading, archive, smart, leaving]);
  await world.put("folderCardCounts", [
    doc("folderCardCounts", {
      folderId: reading._id,
      userId: TEAK_USER,
      shard: 0,
      count: 4,
    }),
    doc("folderCardCounts", {
      folderId: reading._id,
      userId: TEAK_USER,
      shard: 2,
      count: -1,
    }),
  ]);
  await world.put("cards", [citrus, linked, archived, trashed, theirs]);
  await world.put("highlights", [
    highlight({ quote: "later", start: 50, end: 60, createdAt: 1 }),
    highlight({ quote: "loose", unanchored: true, createdAt: 0 }),
    highlight({ quote: "first", start: 5, end: 9, createdAt: 2 }),
    highlight({
      quote: "not yours",
      userId: OTHER_USER,
      cardId: theirs._id,
      createdAt: 3,
    }),
  ]);
  await world.put("folderRuleRuns", [run]);
  await world.put("cardSearchTags", [
    tagRow("design"),
    tagRow("design", { cardId: linked._id }),
    tagRow("art"),
    tagRow("old", { isArchived: true }),
  ]);
});

describe("folders", () => {
  test("lists live folders by name, with counts, rules or a search", async () => {
    const { body } = await callApp(world, "folders:listFolders");
    expect(body.map((entry: { name: string }) => entry.name)).toEqual([
      "Archive",
      "Links",
      "reading",
    ]);
    const [first, links, last] = body;
    expect(first).toMatchObject({
      color: "pink",
      rules: {
        autoTags: ["kept"],
        autoFile: { query: "type:link", enabled: false },
      },
      activeCardCount: 0,
    });
    expect(links).toMatchObject({ kind: "smart", query: "type:link" });
    expect(links.rules).toBeUndefined();
    expect(last).toMatchObject({
      activeCardCount: 3,
      rules: { autoTags: [], autoFile: null },
    });
  });

  test("answers no one's folders when signed out", async () => {
    expect(
      (await callApp(world, "folders:listFolders", {}, { caller: null })).body
    ).toEqual([]);
    expect(
      (
        await callApp(
          world,
          "folders:getFolder",
          { folderId: reading._id },
          { caller: null }
        )
      ).body
    ).toBeNull();
  });

  test("a folder being deleted reads as missing, in the app and /v1", async () => {
    expect(
      (await callApp(world, "folders:getFolder", { folderId: leaving._id }))
        .body
    ).toBeNull();
    const answer = await callV1(world, "getFolder", { folderId: leaving._id });
    expect(answer).toEqual({
      status: 404,
      body: { code: "NOT_FOUND", error: "Folder not found" },
    });
  });

  test("/v1 serializes folders as the public API does", async () => {
    const { body } = await callV1(world, "getFolder", { folderId: smart._id });
    expect(body).toMatchObject({
      id: smart._id,
      kind: "smart",
      query: "type:link",
      cardCount: null,
      rules: null,
      color: null,
      ruleRunId: null,
    });
  });

  test("a rule run says what it changed and whether it can be undone", async () => {
    const { body } = await callApp(world, "folders:getFolderRuleRun", {
      folderId: archive._id,
      runId: run._id,
    });
    expect(body).toMatchObject({
      status: "done",
      changedCount: 3,
      completedAt: 1500,
      canUndo: true,
    });
    expect(
      (
        await callApp(world, "folders:getFolderRuleRun", {
          folderId: reading._id,
          runId: run._id,
        })
      ).body
    ).toBeNull();
  });

  test("/v1 rule runs need the folder, then the run", async () => {
    const noFolder = await callV1(world, "getFolderRuleRun", {
      folderId: leaving._id,
      runId: run._id,
    });
    expect(noFolder.status).toBe(404);
    expect(noFolder.body.error).toBe("Folder not found");
    const noRun = await callV1(world, "getFolderRuleRun", {
      folderId: reading._id,
      runId: run._id,
    });
    expect(noRun.body).toEqual({
      code: "NOT_FOUND",
      error: "Rule run not found",
    });
  });
});

describe("folders:previewFolderRule", () => {
  const preview = async (query: string) =>
    (await callApp(world, "folders:previewFolderRule", { query })).body;

  test("counts the newest cards the rule would file: archived in, Trash out", async () => {
    expect(await preview("citrus")).toEqual({ matches: 3, capped: false });
    expect(await preview("citrus is:fav")).toEqual({
      matches: 1,
      capped: false,
    });
    expect(await preview("is:archived")).toEqual({
      matches: 1,
      capped: false,
    });
    expect(await preview("citrus -type:link")).toEqual({
      matches: 2,
      capped: false,
    });
  });

  test("stops reading at Convex's 4 MiB page budget, then at 500 cards", async () => {
    const large = await scenario();
    const big = Array.from({ length: 300 }, (_, index) =>
      card({ content: `citrus ${"x".repeat(20_000)}`, savedAt: index })
    );
    await large.put("cards", big);
    const size = getDocumentSize(big[0] as Record<string, Value>);
    expect(
      (await callApp(large, "folders:previewFolderRule", { query: "citrus" }))
        .body
    ).toEqual({ matches: Math.ceil((4 * 1024 * 1024) / size), capped: true });

    const many = await scenario();
    await many.put(
      "cards",
      Array.from({ length: 501 }, (_, index) =>
        card({ content: "citrus", savedAt: index })
      )
    );
    expect(
      (await callApp(many, "folders:previewFolderRule", { query: "citrus" }))
        .body
    ).toEqual({ matches: 500, capped: true });
  });

  test("explains a search that can't be a rule", async () => {
    expect(await preview("  ")).toEqual({
      error: "Add a search for the cards to file",
    });
    expect(await preview("folder:nowhere")).toEqual({
      error: "No folder named nowhere",
    });
    expect((await preview("folder:links")).error).toBeString();
  });
});

describe("tags", () => {
  test("/v1 counts active cards per tag live without a summary", async () => {
    const { body } = await callV1(world, "listTags");
    expect(body).toEqual({
      items: [
        { name: "design", count: 2 },
        { name: "art", count: 1 },
      ],
      isComplete: true,
    });
  });

  test("the summary refreshes while a refresh is due", async () => {
    expect((await callApp(world, "tags:listTagSummary")).body).toBeNull();
    const local = await scenario();
    await local.put("userTagSummaries", [
      doc("userTagSummaries", {
        userId: TEAK_USER,
        items: [{ name: "design", count: 2, label: "Design" }],
        isComplete: true,
        computedAt: 10,
      }),
    ]);
    await local.put("tagSummaryRefreshes", [
      doc("tagSummaryRefreshes", { userId: TEAK_USER, dueAt: Date.now() }),
    ]);
    expect((await callApp(local, "tags:listTagSummary")).body).toEqual({
      items: [{ name: "design", count: 2, label: "Design" }],
      isComplete: true,
      computedAt: 10,
      isRefreshing: true,
    });
    // A refresh is waiting, so /v1 counts live rather than trust it.
    expect((await callV1(local, "listTags")).body).toEqual({
      items: [],
      isComplete: true,
    });
  });

  test("a live count past 500 tags stops and asks for a summary", async () => {
    const local = await scenario();
    await local.put(
      "cardSearchTags",
      Array.from({ length: 501 }, (_, index) =>
        tagRow(`tag${String(index).padStart(3, "0")}`)
      )
    );
    const listing = listTags(local.stores);
    expect(listing.isComplete).toBe(false);
    expect(listing.requestSummary).toBe(true);
    expect(listing.items).toHaveLength(500);
    expect(listing.items.at(-1)).toEqual({ name: "tag499", count: 1 });
    const v1 = await callV1(local, "listTags");
    expect(v1.body.isComplete).toBe(false);
    expect(v1.body).not.toHaveProperty("requestSummary");
  });

  test("a live count past 8,000 rows stops and asks for a summary", async () => {
    const local = await scenario();
    await local.put(
      "cardSearchTags",
      Array.from({ length: 8000 }, () => tagRow("big"))
    );
    // Reading the tag spends one row of the budget, so 7,999 are counted.
    expect(listTags(local.stores)).toEqual({
      items: [{ name: "big", count: 7999 }],
      isComplete: false,
      requestSummary: true,
    });
  });

  test("tag operations: the caller's own, by ID, and the latest", async () => {
    const local = await scenario();
    const operation = (fields: Record<string, unknown>) =>
      doc("tagOperations", {
        userId: TEAK_USER,
        kind: "rename",
        from: "a",
        status: "completed",
        total: 1,
        processed: 1,
        changed: 1,
        updatedAt: 1,
        ...fields,
      });
    const older = operation({ createdAt: 1, to: "b" });
    const newer = operation({ createdAt: 2, kind: "delete" });
    // The newest operation is someone else's.
    const theirs = operation({ createdAt: 3, userId: OTHER_USER });
    await local.put("tagOperations", [older, newer, theirs]);
    const latest = (await callApp(local, "tags:getLatestTagOperation")).body;
    expect(latest._id).toBe(newer._id);
    expect(
      (
        await callApp(local, "tags:getTagOperation", {
          operationId: theirs._id,
        })
      ).body
    ).toBeNull();
    const v1 = await callV1(local, "getTagOperation", {
      operationId: older._id,
    });
    expect(v1.body).toMatchObject({
      id: older._id,
      to: "b",
      error: null,
      completedAt: null,
    });
  });
});

describe("highlights", () => {
  test("lists a card's highlights in article order, unanchored last", async () => {
    const { body } = await callApp(world, "highlight/highlights:listForCard", {
      cardId: linked._id,
    });
    expect(body.map((row: { quote: string }) => row.quote)).toEqual([
      "first",
      "later",
      "loose",
    ]);
    const v1 = await callV1(world, "listHighlights", { cardId: linked._id });
    expect(v1.body.items.at(-1)).toMatchObject({
      quote: "loose",
      anchored: false,
      note: null,
    });
  });

  test("someone else's card: the app answers none, /v1 not found", async () => {
    expect(
      (
        await callApp(world, "highlight/highlights:listForCard", {
          cardId: theirs._id,
        })
      ).body
    ).toEqual([]);
    expect(
      await callV1(world, "listHighlights", { cardId: theirs._id })
    ).toEqual({
      status: 404,
      body: { code: "NOT_FOUND", error: "Card not found" },
    });
  });

  test("a card flagged without highlights has none, and a missing one isn't found", async () => {
    expect(
      (
        await callApp(world, "highlight/highlights:listForCard", {
          cardId: citrus._id,
        })
      ).body
    ).toEqual([]);
    expect(
      await callV1(world, "listHighlights", { cardId: "not-a-card" })
    ).toEqual({
      status: 404,
      body: { code: "NOT_FOUND", error: "Card not found" },
    });
  });
});
