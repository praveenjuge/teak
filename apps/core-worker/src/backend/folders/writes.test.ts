import { setSystemTime } from "bun:test";
import { afterEach, beforeEach, describe, expect, it } from "@teak/effect-test";
import {
  FOLDER_ERROR_MESSAGES,
  FOLDER_RULE_RUN_UNDO_MS,
  MAX_FOLDER_RULES,
  MAX_FOLDERS_PER_CARD,
  MAX_FOLDERS_PER_USER,
} from "@teak/shared/folders";
import { Effect } from "effect";
import { callApp } from "../test/readCalls";
import { doc, type Scenario, scenario, userDoc } from "../test/vaultScenario";
import { documents, queuedTasks, runTasks, writeApp } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { FOLDER_DELETE_UNDO_MS } from "./folders";
import { FOLDER_RULE_BATCH_SIZE } from "./rules";

let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

afterEach(() => {
  setSystemTime();
});

const app = (name: Parameters<typeof writeApp>[1], args: unknown = {}) =>
  writeApp(world, name, args);

const createFolder = Effect.fnUntraced(function* (
  args: Record<string, unknown>
) {
  const answer = yield* app("folders:createFolder", args);
  expect(answer.status).toBe(200);
  return answer.body;
});

const card = (fields: Record<string, unknown> = {}) =>
  doc("cards", {
    type: "text",
    content: "a card",
    createdAt: 1000,
    updatedAt: 1000,
    savedAt: 1000,
    ...fields,
  });

const putCards = Effect.fnUntraced(function* (
  ...fields: Record<string, unknown>[]
) {
  const cards = fields.map(card);
  yield* world.put("cards", cards);
  return cards.map((row) => row._id);
});

const putFolders = Effect.fnUntraced(function* (count: number, fields = {}) {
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
  yield* world.put("folders", folders);
  return folders.map((folder) => folder._id);
});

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

const listed = Effect.fnUntraced(function* () {
  return (yield* callApp(world, "folders:listFolders")).body.map(
    (folder: { name: string }) => folder.name
  );
});

const ruleRun = Effect.fnUntraced(function* (folderId: string, runId: string) {
  return (yield* callApp(world, "folders:getFolderRuleRun", {
    folderId,
    runId,
  })).body;
});

describe("creating and editing a folder", () => {
  it.live(
    "refuses a taken name, a bad name and a search on a manual folder",
    () =>
      Effect.gen(function* () {
        yield* createFolder({ name: "Reading" });
        const taken = yield* app("folders:createFolder", { name: "READING" });
        expect(taken.status).toBe(409);
        expect(taken.body).toMatchObject({
          code: "CONFLICT",
          error: FOLDER_ERROR_MESSAGES.DUPLICATE_NAME,
        });
        const empty = yield* app("folders:createFolder", { name: "   " });
        expect(empty.body).toMatchObject({
          code: "INVALID_INPUT",
          error: FOLDER_ERROR_MESSAGES.EMPTY_NAME,
        });
        const query = yield* app("folders:createFolder", {
          name: "Links",
          kind: "manual",
          query: "type:link",
        });
        expect(query.body.error).toBe(
          FOLDER_ERROR_MESSAGES.QUERY_ON_MANUAL_FOLDER
        );
        expect(documents(world, vault.folders)).toHaveLength(1);
      })
  );

  it.live(`an account can have up to ${MAX_FOLDERS_PER_USER} folders`, () =>
    Effect.gen(function* () {
      yield* putFolders(MAX_FOLDERS_PER_USER);
      const refused = yield* app("folders:createFolder", { name: "One more" });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({
        code: "LIMIT_REACHED",
        error: FOLDER_ERROR_MESSAGES.TOO_MANY_FOLDERS,
      });
    })
  );

  it.live(
    "renames and recolors, and a new name follows into every search",
    () =>
      Effect.gen(function* () {
        const reading = yield* createFolder({ name: "Reading", color: "red" });
        const smart = yield* createFolder({
          name: "Unread",
          query: "folder:Reading",
        });
        const inbox = yield* createFolder({
          name: "Inbox",
          autoFileQuery: "folder:Reading tag:later",
        });
        const renamed = yield* app("folders:updateFolder", {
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
        const same = yield* app("folders:updateFolder", {
          folderId: reading._id,
          name: "Books",
        });
        expect(same.body.updatedAt).toBe(renamed.body.updatedAt);
        const missing = yield* app("folders:updateFolder", {
          folderId: "nope",
          name: "x",
        });
        expect(missing.status).toBe(404);
        expect(missing.body.error).toBe(FOLDER_ERROR_MESSAGES.NOT_FOUND);
      })
  );
});

describe("cards in a folder", () => {
  it.live("never puts a card in a smart folder", () =>
    Effect.gen(function* () {
      const smart = yield* createFolder({ name: "Links", query: "type:link" });
      const [id] = yield* putCards({});
      const added = yield* app("folders:addCardsToFolder", {
        folderId: smart._id,
        cardIds: [id],
      });
      expect(added.status).toBe(409);
      expect(added.body.code).toBe("SMART_FOLDER");
      const set = yield* app("folders:setCardFolders", {
        cardId: id,
        folderIds: [smart._id],
      });
      expect(set.body.code).toBe("SMART_FOLDER");
    })
  );

  it.live(`sets a card's folders, up to ${MAX_FOLDERS_PER_CARD}`, () =>
    Effect.gen(function* () {
      const folderIds = yield* putFolders(MAX_FOLDERS_PER_CARD + 1);
      const [id] = yield* putCards({});
      const full = folderIds.slice(0, MAX_FOLDERS_PER_CARD);
      const set = yield* app("folders:setCardFolders", {
        cardId: id,
        folderIds: [...full, full[0]],
      });
      expect(set.body).toEqual(full);
      expect(cardOf(id)?.folderIds).toEqual(full);
      const added = yield* app("folders:addCardsToFolder", {
        folderId: folderIds.at(-1),
        cardIds: [id],
      });
      expect(added.body).toEqual({
        updatedIds: [],
        failedIds: [id],
        folderLimitIds: [id],
      });
      const cleared = yield* app("folders:setCardFolders", {
        cardId: id,
        folderIds: [],
      });
      expect(cleared.body).toEqual([]);
      expect(cardOf(id)?.folderIds).toBeUndefined();
      expect(documents(world, vault.folderCards)).toEqual([]);
    })
  );
});

describe("folder rules", () => {
  it.live("a run pages through a library bigger than one batch", () =>
    Effect.gen(function* () {
      const ids = yield* putCards(
        ...Array.from({ length: FOLDER_RULE_BATCH_SIZE * 2 + 3 }, () => ({
          aiTags: ["fonts"],
        }))
      );
      const folder = yield* createFolder({
        name: "Fonts",
        autoFileQuery: "tag:fonts",
      });
      expect(folder.ruleRunId).toEqual(expect.any(String));
      expect(yield* ruleRun(folder._id, folder.ruleRunId)).toMatchObject({
        status: "done",
        filedCount: ids.length,
        taggedCount: 0,
      });
      for (const id of ids) {
        expect(cardOf(id)?.folderIds).toEqual([folder._id]);
      }
      expect(activeCount(folder._id)).toBe(ids.length);
    })
  );

  it.live(
    "undo takes back only what is still true, and the rule doesn't redo it",
    () =>
      Effect.gen(function* () {
        const folder = yield* createFolder({ name: "Fonts" });
        const [kept, retagged] = yield* putCards(
          { aiTags: ["fonts"] },
          { aiTags: ["fonts"] }
        );
        const saved = yield* app("folders:updateFolder", {
          folderId: folder._id,
          autoTags: ["type"],
          autoFileQuery: "tag:fonts",
        });
        const runId = saved.body.ruleRunId as string;
        yield* app("cards:updateCardField", {
          cardId: retagged,
          field: "tags",
          value: ["mine"],
        });
        const undo = () =>
          app("folders:undoFolderRuleRun", { folderId: folder._id, runId });
        expect((yield* undo()).body).toMatchObject({
          status: "undoing",
          canUndo: false,
        });
        expect(yield* ruleRun(folder._id, runId)).toMatchObject({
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
        expect((yield* undo()).body.status).toBe("undone");

        yield* app("folders:updateFolder", {
          folderId: folder._id,
          autoFileEnabled: false,
        });
        const resumed = yield* app("folders:updateFolder", {
          folderId: folder._id,
          autoFileEnabled: true,
        });
        expect(resumed.body.ruleRunId).not.toBe(runId);
        expect(
          yield* ruleRun(folder._id, resumed.body.ruleRunId)
        ).toMatchObject({
          status: "done",
          filedCount: 0,
        });
        expect(cardOf(kept)?.folderIds).toBeUndefined();
      })
  );

  it.live(
    "a run can't be undone after a day, and an unknown run isn't found",
    () =>
      Effect.gen(function* () {
        yield* putCards({ aiTags: ["fonts"] });
        const folder = yield* createFolder({
          name: "Fonts",
          autoFileQuery: "tag:fonts",
        });
        setSystemTime(new Date(Date.now() + FOLDER_RULE_RUN_UNDO_MS + 1));
        expect((yield* ruleRun(folder._id, folder.ruleRunId)).canUndo).toBe(
          false
        );
        const late = yield* app("folders:undoFolderRuleRun", {
          folderId: folder._id,
          runId: folder.ruleRunId,
        });
        expect(late.status).toBe(409);
        expect(late.body).toMatchObject({
          code: "CONFLICT",
          error: FOLDER_ERROR_MESSAGES.RULE_RUN_EXPIRED,
        });
        const unknown = yield* app("folders:undoFolderRuleRun", {
          folderId: folder._id,
          runId: "r".repeat(32),
        });
        expect(unknown.status).toBe(404);
        expect(unknown.body.error).toBe(
          FOLDER_ERROR_MESSAGES.RULE_RUN_NOT_FOUND
        );
      })
  );

  it.live(
    "rules refuse mood: and too many tags, and cap the folders with rules",
    () =>
      Effect.gen(function* () {
        const folder = yield* createFolder({ name: "Mood" });
        const like = yield* app("folders:updateFolder", {
          folderId: folder._id,
          autoFileQuery: "mood:calm",
        });
        expect(like.body.error).toBe(
          FOLDER_ERROR_MESSAGES.RULE_QUERY_SIMILARITY
        );
        const tags = yield* app("folders:updateFolder", {
          folderId: folder._id,
          autoTags: Array.from({ length: 11 }, (_, index) => `t${index}`),
        });
        expect(tags.body.error).toBe(FOLDER_ERROR_MESSAGES.TOO_MANY_AUTO_TAGS);
        yield* putFolders(MAX_FOLDER_RULES - 1, {
          hasRules: true,
          autoTags: ["x"],
        });
        const fonts = yield* createFolder({
          name: "Fonts",
          autoTags: ["type"],
        });
        const calm = { folderId: folder._id, autoTags: ["calm"] };
        const limited = yield* app("folders:updateFolder", calm);
        expect(limited.status).toBe(409);
        expect(limited.body.code).toBe("RULE_LIMIT");
        expect(folderRow(folder._id)?.hasRules).toBeUndefined();
        yield* app("folders:updateFolder", {
          folderId: fonts._id,
          autoTags: [],
          autoFileQuery: null,
        });
        expect(folderRow(fonts._id)?.hasRules).toBeUndefined();
        expect(folderRow(fonts._id)?.autoTags).toBeUndefined();
        expect((yield* app("folders:updateFolder", calm)).body.rules).toEqual({
          autoTags: ["calm"],
          autoFile: null,
        });
      })
  );
});

describe("folder auto-tags with a #", () => {
  it.live(
    "a new one loses the #; a saved one stays when the rules are saved again",
    () =>
      Effect.gen(function* () {
        const created = yield* createFolder({
          name: "Reads",
          autoTags: ["#Later"],
        });
        expect(folderRow(created._id)?.autoTags).toEqual(["Later"]);
        const [saved] = yield* putFolders(1, {
          hasRules: true,
          autoTags: ["#reading"],
        });
        yield* app("folders:updateFolder", {
          folderId: saved,
          autoTags: ["#reading", "#web"],
        });
        expect(folderRow(saved)?.autoTags).toEqual(["#reading", "web"]);
        yield* app("folders:updateFolder", {
          folderId: saved,
          autoTags: ["#Reading", "web"],
        });
        expect(folderRow(saved)?.autoTags).toEqual(["#Reading", "web"]);
      })
  );
});

describe("deleting a folder", () => {
  it.live(
    "hides it at once, and Undo brings it back before the cards are detached",
    () =>
      Effect.gen(function* () {
        const folder = yield* createFolder({ name: "Trip" });
        const [id] = yield* putCards({});
        yield* app("folders:addCardsToFolder", {
          folderId: folder._id,
          cardIds: [id],
        });
        const deleted = yield* app("folders:deleteFolder", {
          folderId: folder._id,
        });
        expect(deleted.body).toBe(folder._id);
        expect(yield* listed()).toEqual([]);
        expect(cardOf(id)?.folderIds).toEqual([folder._id]);
        expect(queuedTasks(world)).toMatchObject([
          { name: "folders.deleteFolderBatch", args: { folderId: folder._id } },
        ]);
        const restored = yield* app("folders:restoreFolder", {
          folderId: folder._id,
        });
        expect(restored.body).toMatchObject({
          name: "Trip",
          activeCardCount: 1,
        });
        expect(yield* listed()).toEqual(["Trip"]);
        yield* runTasks(world, Date.now() + FOLDER_DELETE_UNDO_MS + 1000);
        expect(folderRow(folder._id)).toBeDefined();
        expect(cardOf(id)?.folderIds).toEqual([folder._id]);
      })
  );

  it.live(
    "detaches every card in batches once the window has passed, then removes the folder",
    () =>
      Effect.gen(function* () {
        const folder = yield* createFolder({ name: "Big", autoTags: ["big"] });
        const ids = yield* putCards(...Array.from({ length: 55 }, () => ({})));
        const added = yield* app("folders:addCardsToFolder", {
          folderId: folder._id,
          cardIds: ids,
        });
        expect(added.body.updatedIds).toHaveLength(55);
        expect(documents(world, vault.folderRuleApplications)).toHaveLength(55);
        const deletedAt = Date.now();
        yield* app("folders:deleteFolder", { folderId: folder._id });
        yield* runTasks(world, deletedAt + FOLDER_DELETE_UNDO_MS - 1000);
        expect(folderRow(folder._id)).toBeDefined();
        yield* runTasks(world, Date.now() + FOLDER_DELETE_UNDO_MS + 1000);
        expect(folderRow(folder._id)).toBeUndefined();
        for (const id of ids) {
          expect(cardOf(id)?.folderIds).toBeUndefined();
        }
        expect(documents(world, vault.folderCards)).toEqual([]);
        expect(documents(world, vault.folderRuleApplications)).toEqual([]);
        expect(queuedTasks(world)).toEqual([]);
      })
  );

  it.live("Undo fails once the window has passed or the name was taken", () =>
    Effect.gen(function* () {
      const folder = yield* createFolder({ name: "Trip" });
      const start = Date.now();
      yield* app("folders:deleteFolder", { folderId: folder._id });
      yield* createFolder({ name: "trip" });
      const taken = yield* app("folders:restoreFolder", {
        folderId: folder._id,
      });
      expect(taken.status).toBe(409);
      expect(taken.body.error).toBe(FOLDER_ERROR_MESSAGES.DUPLICATE_NAME);
      setSystemTime(new Date(start + FOLDER_DELETE_UNDO_MS + 1000));
      const late = yield* app("folders:restoreFolder", {
        folderId: folder._id,
      });
      expect(late.status).toBe(409);
      expect(late.body.error).toBe("This folder can no longer be restored");
    })
  );

  it.live("a batch from an undone delete leaves a later delete alone", () =>
    Effect.gen(function* () {
      const folder = yield* createFolder({ name: "Trip" });
      const first = Date.now();
      yield* app("folders:deleteFolder", { folderId: folder._id });
      yield* app("folders:restoreFolder", { folderId: folder._id });
      setSystemTime(new Date(first + 5000));
      yield* app("folders:deleteFolder", { folderId: folder._id });
      yield* runTasks(world, first + FOLDER_DELETE_UNDO_MS + 1000);
      expect(folderRow(folder._id)?.deletingAt).toBe(first + 5000);
      yield* runTasks(world, first + 5000 + FOLDER_DELETE_UNDO_MS + 1000);
      expect(folderRow(folder._id)).toBeUndefined();
    })
  );
});
