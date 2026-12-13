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
} from "@teak/shared/folders";
import { callApp } from "../test/readCalls";
import { doc, type Scenario, scenario, userDoc } from "../test/vaultScenario";
import { documents, queuedTasks, runTasks, writeApp } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { FOLDER_DELETE_UNDO_MS } from "./folders";
import { FOLDER_RULE_BATCH_SIZE } from "./rules";

// The folder writes in a test vault: the folder rows,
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
  documents(world, vault.folderCards).filter(
    (row) =>
      row.folderId === folderId &&
      row.isDeleted !== true &&
      row.isArchived !== true
  ).length;

const listed = async () =>
  (await callApp(world, "folders:listFolders")).body.map(
    (folder: { name: string }) => folder.name
  );

const ruleRun = async (folderId: string, runId: string) =>
  (await callApp(world, "folders:getFolderRuleRun", { folderId, runId })).body;

describe("creating and editing a folder", () => {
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
});

describe("cards in a folder", () => {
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

describe("folder auto-tags with a #", () => {
  test("a new one loses the #; a saved one stays when the rules are saved again", async () => {
    const created = await createFolder({ name: "Reads", autoTags: ["#Later"] });
    expect(folderRow(created._id)?.autoTags).toEqual(["Later"]);
    const [saved] = await putFolders(1, {
      hasRules: true,
      autoTags: ["#reading"],
    });
    await app("folders:updateFolder", {
      folderId: saved,
      autoTags: ["#reading", "#web"],
    });
    expect(folderRow(saved)?.autoTags).toEqual(["#reading", "web"]);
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
    expect(queuedTasks(world)).toMatchObject([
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
    expect(documents(world, vault.folderRuleApplications)).toEqual([]);
    expect(queuedTasks(world)).toEqual([]);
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
