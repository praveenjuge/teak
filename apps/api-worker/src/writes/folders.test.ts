import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import {
  FOLDER_ERROR_MESSAGES,
  FOLDER_RULE_RUN_UNDO_MS,
  MAX_FOLDER_RULES,
  MAX_FOLDERS_PER_CARD,
  MAX_FOLDERS_PER_USER,
} from "@teak/convex/shared/folders";
import { callApp } from "../test/readCalls";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents, runTasks, writeApp, writeV1 } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { FOLDER_DELETE_UNDO_MS } from "./folders/folders";
import { FOLDER_RULE_BATCH_SIZE } from "./folders/rules";

// The folder writes in a test vault, as Convex leaves them: the folder rows,
// card rows, folder rows and counts a change keeps in step, a rule run from
// start to done and its undo, and a delete that can be undone until its
// delayed batch detaches the cards.

let world: Scenario;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

afterEach(() => {
  setSystemTime();
});

const app = (name: Parameters<typeof writeApp>[1], args: unknown = {}) =>
  writeApp(world, name, args);

const createFolder = async (args: Record<string, unknown>) => {
  const answer = await app("folders:createFolder", args);
  expect(answer.status).toBe(200);
  return answer.body;
};

const card = (fields: Record<string, unknown> = {}) =>
  doc("cards", {
    userId: TEAK_USER,
    type: "text",
    content: "a card",
    createdAt: 1000,
    updatedAt: 1000,
    savedAt: 1000,
    ...fields,
  });

const putCards = async (...fields: Record<string, unknown>[]) => {
  const cards = fields.map(card);
  await world.put("cards", cards);
  return cards.map((row) => row._id);
};

const putFolders = async (count: number, fields = {}) => {
  const folders = Array.from({ length: count }, (_, index) =>
    doc("folders", {
      userId: TEAK_USER,
      name: `Seeded ${index}`,
      nameKey: `seeded ${index}`,
      kind: "manual",
      createdAt: 1,
      updatedAt: 1,
      ...fields,
    })
  );
  await world.put("folders", folders);
  return folders.map((folder) => folder._id);
};

const cardOf = (id?: string) =>
  documents(world, vault.cards).find((row) => row._id === id);

const folderRow = (id: string) =>
  documents(world, vault.folders).find((row) => row._id === id);

const activeCount = (folderId: string) =>
  documents(world, vault.folderCardCounts)
    .filter((row) => row.folderId === folderId)
    .reduce((sum, row) => sum + row.count, 0);

const listed = async () =>
  (await callApp(world, "folders:listFolders")).body.map(
    (folder: { name: string }) => folder.name
  );

const ruleRun = async (folderId: string, runId: string) =>
  (await callApp(world, "folders:getFolderRuleRun", { folderId, runId })).body;

describe("creating and editing a folder", () => {
  test("stores it with its base count, and answers its summary", async () => {
    const folder = await createFolder({ name: "  Reading  ", color: "teal" });
    expect(folder).toEqual({
      _id: expect.any(String),
      name: "Reading",
      color: "teal",
      kind: "manual",
      rules: { autoTags: [], autoFile: null },
      activeCardCount: 0,
      createdAt: expect.any(Number),
      updatedAt: folder.createdAt,
    });
    expect(folderRow(folder._id)).toMatchObject({
      nameKey: "reading",
      userId: TEAK_USER,
    });
    expect(documents(world, vault.folderCardCounts)).toMatchObject([
      { folderId: folder._id, shard: 0, count: 0 },
    ]);
    expect(await listed()).toEqual(["Reading"]);
  });

  test("refuses a taken name, a bad name and a search on a manual folder", async () => {
    await createFolder({ name: "Reading" });
    const taken = await app("folders:createFolder", { name: "READING" });
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({
      code: "CONFLICT",
      error: FOLDER_ERROR_MESSAGES.DUPLICATE_NAME,
    });
    const empty = await app("folders:createFolder", { name: "   " });
    expect(empty.body).toMatchObject({
      code: "INVALID_INPUT",
      error: FOLDER_ERROR_MESSAGES.EMPTY_NAME,
    });
    const query = await app("folders:createFolder", {
      name: "Links",
      kind: "manual",
      query: "type:link",
    });
    expect(query.body.error).toBe(FOLDER_ERROR_MESSAGES.QUERY_ON_MANUAL_FOLDER);
    expect(documents(world, vault.folders)).toHaveLength(1);
  });

  test(`an account can have up to ${MAX_FOLDERS_PER_USER} folders`, async () => {
    await putFolders(MAX_FOLDERS_PER_USER);
    const refused = await app("folders:createFolder", { name: "One more" });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: "LIMIT_REACHED",
      error: FOLDER_ERROR_MESSAGES.TOO_MANY_FOLDERS,
    });
  });

  test("a smart folder saves its search in canonical form, and the search is checked", async () => {
    const smart = await createFolder({ name: "Favorites", query: "favorites" });
    expect(smart).toMatchObject({ kind: "smart", query: "is:fav" });
    expect(smart.rules).toBeUndefined();
    const trash = await app("folders:createFolder", {
      name: "Bin",
      query: "trash",
    });
    expect(trash.body.error).toBe(FOLDER_ERROR_MESSAGES.SMART_FOLDER_TRASH);
    const missing = await app("folders:createFolder", {
      name: "Nested",
      query: "folder:Nowhere",
    });
    expect(missing.body.error).toBe("No folder named Nowhere");
    const rules = await app("folders:updateFolder", {
      folderId: smart._id,
      autoTags: ["x"],
    });
    expect(rules.body.error).toBe(FOLDER_ERROR_MESSAGES.RULES_ON_SMART_FOLDER);
  });

  test("renames and recolors, and a new name follows into every search", async () => {
    const reading = await createFolder({ name: "Reading", color: "red" });
    const smart = await createFolder({
      name: "Unread",
      query: "folder:Reading",
    });
    const inbox = await createFolder({
      name: "Inbox",
      autoFileQuery: "folder:Reading tag:later",
    });
    const renamed = await app("folders:updateFolder", {
      folderId: reading._id,
      name: "Books",
      color: null,
    });
    expect(renamed.body).toMatchObject({ name: "Books" });
    expect(renamed.body.color).toBeUndefined();
    expect(folderRow(reading._id)).toMatchObject({ nameKey: "books" });
    expect(folderRow(smart._id)?.query).toContain("folder:Books");
    expect(folderRow(smart._id)?.query).not.toContain("Reading");
    expect(folderRow(inbox._id)?.autoFileQuery).toContain("folder:Books");
    // Nothing to change answers the folder as it is.
    const same = await app("folders:updateFolder", {
      folderId: reading._id,
      name: "Books",
    });
    expect(same.body.updatedAt).toBe(renamed.body.updatedAt);
    const missing = await app("folders:updateFolder", {
      folderId: "nope",
      name: "x",
    });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe(FOLDER_ERROR_MESSAGES.NOT_FOUND);
  });

  test("checks arguments as Convex does, then the session", async () => {
    const extra = await app("folders:createFolder", { name: "x", nope: 1 });
    expect(extra.status).toBe(400);
    expect(extra.body.error).toContain("extra field `nope`");
    const signedOut = await writeApp(
      world,
      "folders:createFolder",
      { name: "x" },
      { teakUserId: null }
    );
    expect(signedOut.status).toBe(401);
    expect(signedOut.body.code).toBe("UNAUTHENTICATED");
  });
});

describe("cards in a folder", () => {
  test("adds and removes many at once, with rows, counts and failures", async () => {
    const folder = await createFolder({ name: "Reading" });
    const [one, two] = await putCards({}, { isArchived: true });
    const missing = "m".repeat(32);
    const added = await app("folders:addCardsToFolder", {
      folderId: folder._id,
      cardIds: [one, two, one, missing],
    });
    expect(added.body).toEqual({
      updatedIds: [one, two],
      failedIds: [missing],
      folderLimitIds: [],
    });
    expect(cardOf(one)?.folderIds).toEqual([folder._id]);
    expect(documents(world, vault.folderCards)).toHaveLength(2);
    // The archived card is in the folder but not counted.
    expect(activeCount(folder._id)).toBe(1);
    const removed = await app("folders:removeCardsFromFolder", {
      folderId: folder._id,
      cardIds: [one],
    });
    expect(removed.body.updatedIds).toEqual([one]);
    expect(cardOf(one)?.folderIds).toBeUndefined();
    expect(activeCount(folder._id)).toBe(0);
    const none = await app("folders:addCardsToFolder", {
      folderId: folder._id,
      cardIds: [],
    });
    expect(none.body.error).toBe("Choose at least one card");
  });

  test("never puts a card in a smart folder", async () => {
    const smart = await createFolder({ name: "Links", query: "type:link" });
    const [id] = await putCards({});
    const added = await app("folders:addCardsToFolder", {
      folderId: smart._id,
      cardIds: [id],
    });
    expect(added.status).toBe(409);
    expect(added.body.code).toBe("SMART_FOLDER");
    const set = await app("folders:setCardFolders", {
      cardId: id,
      folderIds: [smart._id],
    });
    expect(set.body.code).toBe("SMART_FOLDER");
  });

  test(`sets a card's folders, up to ${MAX_FOLDERS_PER_CARD}`, async () => {
    const folderIds = await putFolders(MAX_FOLDERS_PER_CARD + 1);
    const [id] = await putCards({});
    const full = folderIds.slice(0, MAX_FOLDERS_PER_CARD);
    const set = await app("folders:setCardFolders", {
      cardId: id,
      folderIds: [...full, full[0]],
    });
    expect(set.body).toEqual(full);
    expect(cardOf(id)?.folderIds).toEqual(full);
    const added = await app("folders:addCardsToFolder", {
      folderId: folderIds.at(-1),
      cardIds: [id],
    });
    expect(added.body).toEqual({
      updatedIds: [],
      failedIds: [id],
      folderLimitIds: [id],
    });
    const cleared = await app("folders:setCardFolders", {
      cardId: id,
      folderIds: [],
    });
    expect(cleared.body).toEqual([]);
    expect(cardOf(id)?.folderIds).toBeUndefined();
    expect(documents(world, vault.folderCards)).toEqual([]);
  });
});

describe("folder rules", () => {
  test("saving rules tags the folder's cards and files matching ones, archived too but not Trash", async () => {
    const folder = await createFolder({ name: "Fonts" });
    const [member, match, archived, trashed, other] = await putCards(
      {},
      { aiTags: ["fonts"] },
      { aiTags: ["fonts"], isArchived: true },
      { aiTags: ["fonts"], isDeleted: true, deletedAt: 1 },
      { aiTags: ["cats"] }
    );
    await app("folders:addCardsToFolder", {
      folderId: folder._id,
      cardIds: [member],
    });
    const saved = await app("folders:updateFolder", {
      folderId: folder._id,
      autoTags: ["type"],
      autoFileQuery: "tag:fonts",
    });
    expect(saved.body.rules).toEqual({
      autoTags: ["type"],
      autoFile: { query: "tag:fonts", enabled: true },
    });
    const runId = saved.body.ruleRunId as string;
    expect(await ruleRun(folder._id, runId)).toMatchObject({
      status: "done",
      filedCount: 2,
      taggedCount: 3,
      changedCount: 3,
      canUndo: true,
      completedAt: expect.any(Number),
    });
    expect(cardOf(member)?.tags).toEqual(["type"]);
    for (const id of [match, archived]) {
      expect(cardOf(id)).toMatchObject({
        folderIds: [folder._id],
        tags: ["type"],
      });
    }
    expect(cardOf(trashed)?.folderIds).toBeUndefined();
    expect(cardOf(other)?.folderIds).toBeUndefined();
    expect(folderRow(folder._id)).toMatchObject({
      hasRules: true,
      ruleRunId: runId,
    });
    expect(activeCount(folder._id)).toBe(2);
    expect(documents(world, vault.folderRuleRunChanges)).toHaveLength(3);
    expect(documents(world, vault.folderRuleRuns)[0]?.cursor).toBeUndefined();
    // Tag rows follow the cards the run tagged.
    expect(
      documents(world, vault.userTagCounts).find((row) => row.tag === "type")
        ?.count
    ).toBe(2);
  });

  test("a run pages through a library bigger than one batch", async () => {
    const ids = await putCards(
      ...Array.from({ length: FOLDER_RULE_BATCH_SIZE * 2 + 3 }, () => ({
        aiTags: ["fonts"],
      }))
    );
    const folder = await createFolder({
      name: "Fonts",
      autoFileQuery: "tag:fonts",
    });
    expect(folder.ruleRunId).toEqual(expect.any(String));
    expect(await ruleRun(folder._id, folder.ruleRunId)).toMatchObject({
      status: "done",
      filedCount: ids.length,
      taggedCount: 0,
    });
    for (const id of ids) {
      expect(cardOf(id)?.folderIds).toEqual([folder._id]);
    }
    expect(activeCount(folder._id)).toBe(ids.length);
  });

  test("undo takes back only what is still true, and the rule doesn't redo it", async () => {
    const folder = await createFolder({ name: "Fonts" });
    const [kept, retagged] = await putCards(
      { aiTags: ["fonts"] },
      { aiTags: ["fonts"] }
    );
    const saved = await app("folders:updateFolder", {
      folderId: folder._id,
      autoTags: ["type"],
      autoFileQuery: "tag:fonts",
    });
    const runId = saved.body.ruleRunId as string;
    // Someone swaps the rule's tag for one of their own, then undoes.
    await app("cards:updateCardField", {
      cardId: retagged,
      field: "tags",
      value: ["mine"],
    });
    const undo = () =>
      app("folders:undoFolderRuleRun", { folderId: folder._id, runId });
    expect((await undo()).body).toMatchObject({
      status: "undoing",
      canUndo: false,
    });
    expect(await ruleRun(folder._id, runId)).toMatchObject({
      status: "undone",
      canUndo: false,
    });
    const after = [cardOf(kept), cardOf(retagged)].map((row) => [
      row?.folderIds,
      row?.tags,
    ]);
    expect(after).toEqual([
      [undefined, undefined],
      [undefined, ["mine"]],
    ]);
    expect(documents(world, vault.folderRuleRunChanges)).toEqual([]);
    expect(activeCount(folder._id)).toBe(0);
    // Undoing again answers the run as it is.
    expect((await undo()).body.status).toBe("undone");

    // Turning the search off and on runs it again; it files neither card.
    await app("folders:updateFolder", {
      folderId: folder._id,
      autoFileEnabled: false,
    });
    const resumed = await app("folders:updateFolder", {
      folderId: folder._id,
      autoFileEnabled: true,
    });
    expect(resumed.body.ruleRunId).not.toBe(runId);
    expect(await ruleRun(folder._id, resumed.body.ruleRunId)).toMatchObject({
      status: "done",
      filedCount: 0,
    });
    expect(cardOf(kept)?.folderIds).toBeUndefined();
  });

  test("a run can't be undone after a day, and an unknown run isn't found", async () => {
    await putCards({ aiTags: ["fonts"] });
    const folder = await createFolder({
      name: "Fonts",
      autoFileQuery: "tag:fonts",
    });
    setSystemTime(new Date(Date.now() + FOLDER_RULE_RUN_UNDO_MS + 1));
    expect((await ruleRun(folder._id, folder.ruleRunId)).canUndo).toBe(false);
    const late = await app("folders:undoFolderRuleRun", {
      folderId: folder._id,
      runId: folder.ruleRunId,
    });
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({
      code: "CONFLICT",
      error: FOLDER_ERROR_MESSAGES.RULE_RUN_EXPIRED,
    });
    const unknown = await app("folders:undoFolderRuleRun", {
      folderId: folder._id,
      runId: "r".repeat(32),
    });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe(FOLDER_ERROR_MESSAGES.RULE_RUN_NOT_FOUND);
  });

  test("saving again ends a run copied mid-pass, and finishes what it had left", async () => {
    // A run Convex was still tagging when the account was copied.
    const running = doc("folderRuleRuns", {
      userId: TEAK_USER,
      status: "running",
      phase: "tag",
      cursor: "convex-cursor",
      filedCount: 0,
      taggedCount: 0,
      createdAt: 1,
      updatedAt: 1,
      expiresAt: Date.now() + FOLDER_RULE_RUN_UNDO_MS,
    });
    const [folderId] = await putFolders(1, {
      autoTags: ["type"],
      hasRules: true,
      ruleRunId: running._id,
    });
    await world.put("folderRuleRuns", [{ ...running, folderId }]);
    const [member, match] = await putCards(
      { folderIds: [folderId] },
      { aiTags: ["serif"] }
    );
    await world.put("folderCards", [
      doc("folderCards", {
        folderId,
        cardId: member,
        userId: TEAK_USER,
        type: "text",
        cardCreatedAt: 1000,
        cardSavedAt: 1000,
        addedAt: 1,
      }),
    ]);
    // Only the search is new, but the old run's tags still get applied.
    const saved = await app("folders:updateFolder", {
      folderId,
      autoFileQuery: "tag:serif",
    });
    expect((await ruleRun(folderId as string, running._id)).status).toBe(
      "superseded"
    );
    expect(
      await ruleRun(folderId as string, saved.body.ruleRunId)
    ).toMatchObject({ status: "done", filedCount: 1, taggedCount: 2 });
    expect(cardOf(member)?.tags).toEqual(["type"]);
    expect(cardOf(match)).toMatchObject({
      folderIds: [folderId],
      tags: ["type"],
    });
  });

  test("rules refuse mood: and too many tags, and cap the folders with rules", async () => {
    const folder = await createFolder({ name: "Mood" });
    const like = await app("folders:updateFolder", {
      folderId: folder._id,
      autoFileQuery: "mood:calm",
    });
    expect(like.body.error).toBe(FOLDER_ERROR_MESSAGES.RULE_QUERY_SIMILARITY);
    const tags = await app("folders:updateFolder", {
      folderId: folder._id,
      autoTags: Array.from({ length: 11 }, (_, index) => `t${index}`),
    });
    expect(tags.body.error).toBe(FOLDER_ERROR_MESSAGES.TOO_MANY_AUTO_TAGS);
    await putFolders(MAX_FOLDER_RULES - 1, { hasRules: true, autoTags: ["x"] });
    const fonts = await createFolder({ name: "Fonts", autoTags: ["type"] });
    const calm = { folderId: folder._id, autoTags: ["calm"] };
    const limited = await app("folders:updateFolder", calm);
    expect(limited.status).toBe(409);
    expect(limited.body.code).toBe("RULE_LIMIT");
    expect(folderRow(folder._id)?.hasRules).toBeUndefined();
    // Clearing every rule of a folder frees its place.
    await app("folders:updateFolder", {
      folderId: fonts._id,
      autoTags: [],
      autoFileQuery: null,
    });
    expect(folderRow(fonts._id)?.hasRules).toBeUndefined();
    expect(folderRow(fonts._id)?.autoTags).toBeUndefined();
    expect((await app("folders:updateFolder", calm)).body.rules).toEqual({
      autoTags: ["calm"],
      autoFile: null,
    });
  });
});

describe("deleting a folder", () => {
  test("hides it at once, and Undo brings it back before the cards are detached", async () => {
    const folder = await createFolder({ name: "Trip" });
    const [id] = await putCards({});
    await app("folders:addCardsToFolder", {
      folderId: folder._id,
      cardIds: [id],
    });
    const deleted = await app("folders:deleteFolder", { folderId: folder._id });
    expect(deleted.body).toBe(folder._id);
    expect(await listed()).toEqual([]);
    expect(cardOf(id)?.folderIds).toEqual([folder._id]);
    expect(documents(world, vault.vaultTasks)).toMatchObject([
      { name: "folders.deleteFolderBatch", args: { folderId: folder._id } },
    ]);
    const restored = await app("folders:restoreFolder", {
      folderId: folder._id,
    });
    expect(restored.body).toMatchObject({ name: "Trip", activeCardCount: 1 });
    expect(await listed()).toEqual(["Trip"]);
    // The batch left behind sees the delete was undone.
    await runTasks(world, Date.now() + FOLDER_DELETE_UNDO_MS + 1000);
    expect(folderRow(folder._id)).toBeDefined();
    expect(cardOf(id)?.folderIds).toEqual([folder._id]);
  });

  test("detaches every card in batches once the window has passed, then removes the folder", async () => {
    const folder = await createFolder({ name: "Big", autoTags: ["big"] });
    const ids = await putCards(...Array.from({ length: 55 }, () => ({})));
    const added = await app("folders:addCardsToFolder", {
      folderId: folder._id,
      cardIds: ids,
    });
    expect(added.body.updatedIds).toHaveLength(55);
    expect(documents(world, vault.folderRuleApplications)).toHaveLength(55);
    const deletedAt = Date.now();
    await app("folders:deleteFolder", { folderId: folder._id });
    // Not due yet.
    await runTasks(world, deletedAt + FOLDER_DELETE_UNDO_MS - 1000);
    expect(folderRow(folder._id)).toBeDefined();
    await runTasks(world, Date.now() + FOLDER_DELETE_UNDO_MS + 1000);
    expect(folderRow(folder._id)).toBeUndefined();
    for (const id of ids) {
      expect(cardOf(id)?.folderIds).toBeUndefined();
    }
    expect(documents(world, vault.folderCards)).toEqual([]);
    expect(documents(world, vault.folderCardCounts)).toEqual([]);
    expect(documents(world, vault.folderRuleApplications)).toEqual([]);
    expect(documents(world, vault.vaultTasks)).toEqual([]);
  });

  test("Undo fails once the window has passed or the name was taken", async () => {
    const folder = await createFolder({ name: "Trip" });
    const start = Date.now();
    await app("folders:deleteFolder", { folderId: folder._id });
    await createFolder({ name: "trip" });
    const taken = await app("folders:restoreFolder", { folderId: folder._id });
    expect(taken.status).toBe(409);
    expect(taken.body.error).toBe(FOLDER_ERROR_MESSAGES.DUPLICATE_NAME);
    setSystemTime(new Date(start + FOLDER_DELETE_UNDO_MS + 1000));
    const late = await app("folders:restoreFolder", { folderId: folder._id });
    expect(late.status).toBe(409);
    expect(late.body.error).toBe("This folder can no longer be restored");
  });

  test("a batch from an undone delete leaves a later delete alone", async () => {
    const folder = await createFolder({ name: "Trip" });
    const first = Date.now();
    await app("folders:deleteFolder", { folderId: folder._id });
    await app("folders:restoreFolder", { folderId: folder._id });
    setSystemTime(new Date(first + 5000));
    await app("folders:deleteFolder", { folderId: folder._id });
    await runTasks(world, first + FOLDER_DELETE_UNDO_MS + 1000);
    // The second delete can still be undone.
    expect(folderRow(folder._id)?.deletingAt).toBe(first + 5000);
    await runTasks(world, first + 5000 + FOLDER_DELETE_UNDO_MS + 1000);
    expect(folderRow(folder._id)).toBeUndefined();
  });
});

describe("/v1 folders", () => {
  test("creates, edits and deletes a folder, answered as Convex answers", async () => {
    const created = await writeV1(world, "createFolder", {
      body: { name: "Reading", color: "blue", autoTags: ["later"] },
    });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: expect.any(String),
      name: "Reading",
      color: "blue",
      kind: "manual",
      query: null,
      cardCount: 0,
      rules: { autoTags: ["later"], autoFile: null },
      ruleRunId: null,
      createdAt: expect.any(Number),
      updatedAt: expect.any(Number),
    });
    const folderId = created.body.id as string;
    const updated = await writeV1(world, "updateFolder", {
      params: { folderId },
      body: { name: "Books", color: null },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ name: "Books", color: null });
    const deleted = await writeV1(world, "deleteFolder", {
      params: { folderId },
    });
    expect([deleted.status, deleted.body]).toEqual([204, null]);
    const gone = await writeV1(world, "updateFolder", {
      params: { folderId },
      body: { name: "Again" },
    });
    expect(gone).toMatchObject({
      status: 404,
      body: { code: "NOT_FOUND", error: FOLDER_ERROR_MESSAGES.NOT_FOUND },
    });
  });

  test("refuses a bad body and a taken name with the API's codes", async () => {
    const smart = await writeV1(world, "createFolder", {
      body: { name: "Links", kind: "smart" },
    });
    expect(smart).toMatchObject({
      status: 400,
      body: { code: "INVALID_INPUT", error: "A smart folder needs a `query`" },
    });
    await writeV1(world, "createFolder", { body: { name: "Links" } });
    const taken = await writeV1(world, "createFolder", {
      body: { name: "links" },
    });
    expect(taken).toMatchObject({
      status: 409,
      body: { code: "CONFLICT", error: FOLDER_ERROR_MESSAGES.DUPLICATE_NAME },
    });
  });

  test("adds and removes cards, with strings that can't be card IDs failed last", async () => {
    const folder = await createFolder({ name: "Reading" });
    const [one] = await putCards({});
    const missing = "m".repeat(32);
    const added = await writeV1(world, "addCardsToFolder", {
      params: { folderId: folder._id },
      body: { cardIds: ["not-an-id", one, missing] },
    });
    expect(added.status).toBe(200);
    expect(added.body).toEqual({
      updatedIds: [one],
      failedIds: [missing, "not-an-id"],
      folderLimitIds: [],
    });
    const removed = await writeV1(world, "removeCardsFromFolder", {
      params: { folderId: folder._id },
      body: { cardIds: [one] },
    });
    expect(removed.body.updatedIds).toEqual([one]);
    expect(cardOf(one)?.folderIds).toBeUndefined();
    const smart = await createFolder({ name: "Links", query: "type:link" });
    const refused = await writeV1(world, "addCardsToFolder", {
      params: { folderId: smart._id },
      body: { cardIds: ["not-an-id"] },
    });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("SMART_FOLDER");
  });

  test("undoes a rule run", async () => {
    const [id] = await putCards({ aiTags: ["fonts"] });
    const folder = await createFolder({
      name: "Fonts",
      autoFileQuery: "tag:fonts",
    });
    expect(cardOf(id)?.folderIds).toEqual([folder._id]);
    const undo = await writeV1(world, "undoFolderRuleRun", {
      params: { folderId: folder._id, runId: folder.ruleRunId },
    });
    expect(undo.status).toBe(200);
    expect(undo.body).toEqual({
      id: folder.ruleRunId,
      folderId: folder._id,
      status: "undoing",
      filedCount: 1,
      taggedCount: 0,
      canUndo: false,
      createdAt: expect.any(Number),
      completedAt: expect.any(Number),
    });
    expect(cardOf(id)?.folderIds).toBeUndefined();
    const unknown = await writeV1(world, "undoFolderRuleRun", {
      params: { folderId: folder._id, runId: "nope" },
    });
    expect(unknown).toMatchObject({
      status: 404,
      body: {
        code: "NOT_FOUND",
        error: FOLDER_ERROR_MESSAGES.RULE_RUN_NOT_FOUND,
      },
    });
  });
});
