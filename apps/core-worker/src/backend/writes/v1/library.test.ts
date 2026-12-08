import { beforeEach, describe, expect, test } from "bun:test";
import { filesCardKeyPrefix } from "@teak/shared/files/storage";
import { callV1, session } from "../../test/readCalls";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents, testSession, writeV1 } from "../../test/writeCalls";
import * as vault from "../../vault/schema";

// What the web app's library, card saves and bulk folder moves call on
// `/v1` as a Teak app's session.

let world: Scenario;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

const signedIn = { session: testSession(TEAK_USER) };

const read = (
  operationId: Parameters<typeof callV1>[1],
  query = "",
  params: Record<string, string> = {}
) =>
  callV1(world, operationId, params, `https://api.teakvault.com/v1${query}`, {
    caller: session(),
  });

const create = async (body: Record<string, unknown>) => {
  const answer = await writeV1(world, "createCard", { ...signedIn, body });
  expect(answer.status).toBe(200);
  return answer.body.cardId as string;
};

const library = (query: string) =>
  read("listLibraryCards", `/cards/library${query}`);

describe("the library grid", () => {
  test("pages the grid's search, each card in the list shape", async () => {
    const first = await create({ content: "Alpha note", tags: ["keep"] });
    const second = await create({ content: "Beta note" });
    await create({ content: "Gamma", tags: ["keep"] });

    const page = await library("?limit=2");
    expect(page.status).toBe(200);
    expect(page.body.items).toHaveLength(2);
    expect(page.body.pageInfo.hasMore).toBe(true);
    expect(page.body.items[0]).toMatchObject({
      content: "Gamma",
      isPinned: false,
      type: "text",
      hasOcrText: false,
      visualStyles: [],
    });
    const next = await library(
      `?limit=2&cursor=${encodeURIComponent(page.body.pageInfo.nextCursor)}`
    );
    expect(next.body.items.map((card: { id: string }) => card.id)).toEqual([
      first,
    ]);
    expect(next.body.pageInfo).toEqual({ hasMore: false, nextCursor: null });

    const words = await library("?q=note&sort=oldest");
    expect(words.body.items.map((card: { id: string }) => card.id)).toEqual([
      first,
      second,
    ]);
    const tagged = await library("?tag=keep&type=text&type=link");
    expect(tagged.body.items).toHaveLength(2);
  });

  test("leaves out pinned cards, and lists Trash on its own", async () => {
    const pinned = await create({ content: "Pinned" });
    const trashed = await create({ content: "Trashed" });
    const kept = await create({ content: "Kept" });
    await writeV1(world, "setCardPinned", {
      ...signedIn,
      params: { cardId: pinned },
      body: { isPinned: true },
    });
    await writeV1(world, "deleteCard", {
      ...signedIn,
      params: { cardId: trashed },
    });
    const grid = await library("?excludePinned=true");
    expect(grid.body.items.map((card: { id: string }) => card.id)).toEqual([
      kept,
    ]);
    const trash = await library("?trashed=true");
    expect(trash.body.items).toMatchObject([{ id: trashed, isDeleted: true }]);
  });

  test("refuses a filter it doesn't know", async () => {
    const refused = await library("?archived=sometimes");
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("INVALID_INPUT");
    expect((await library("?folder=nope")).status).toBe(400);
  });

  test("meaning and Best match skip a search with no words", async () => {
    const meaning = await writeV1(world, "requestLibraryMeaning", {
      ...signedIn,
      body: { q: "#design" },
    });
    expect(meaning.status).toBe(200);
    expect(meaning.body).toEqual({ outcome: "skipped" });
    const relevance = await writeV1(world, "requestLibraryRelevance", {
      ...signedIn,
      body: { sort: "relevance", type: ["link"] },
    });
    expect(relevance.body).toEqual({ outcome: "skipped" });
    const refused = await writeV1(world, "requestLibraryMeaning", {
      ...signedIn,
      body: { searchQuery: "cozy" },
    });
    expect(refused.status).toBe(400);
  });
});

describe("media links", () => {
  const prefix = filesCardKeyPrefix("", TEAK_USER);
  const thumbnail = `${prefix}/k1/thumbnail/a.webp`;

  const putImage = async () => {
    const card = doc("cards", {
      userId: TEAK_USER,
      type: "image",
      content: "",
      createdAt: 1,
      updatedAt: 1,
      thumbnailKey: thumbnail,
    });
    await world.put("cards", [card]);
    return card._id;
  };

  const refresh = (cardId: string, body: Record<string, unknown>) =>
    writeV1(world, "refreshCardMediaUrl", {
      ...signedIn,
      params: { cardId },
      body,
    });

  test("signs a fresh link from the link that expired", async () => {
    const cardId = await putImage();
    const object = await refresh(cardId, { key: thumbnail });
    expect(object.body.url).toStartWith(`${world.env.FILES_BASE}/${thumbnail}`);
    const again = await refresh(cardId, { url: object.body.url });
    expect(again.status).toBe(200);
    expect(again.body.url).toStartWith(`${world.env.FILES_BASE}/${thumbnail}`);

    const grid = await refresh(cardId, { key: thumbnail, rendition: "grid" });
    expect(grid.body.url).toContain("/grid/");
    const gridAgain = await refresh(cardId, { url: grid.body.url });
    expect(gridAgain.body.url).toContain("/grid/");
  });

  test("refuses a link that isn't one of the card's files", async () => {
    const cardId = await putImage();
    expect(
      (await refresh(cardId, { url: `https://elsewhere.test/${thumbnail}` }))
        .status
    ).toBe(400);
    expect(
      (
        await refresh(cardId, {
          url: `${world.env.FILES_BASE}/${prefix}/k1/other.webp`,
        })
      ).status
    ).toBe(500);
    expect((await refresh(cardId, {})).status).toBe(400);
    expect(
      (await refresh(cardId, { key: thumbnail, url: thumbnail })).status
    ).toBe(400);
  });
});

describe("saving a link that's in Trash", () => {
  const url = "https://example.com/trashed";

  const trashLink = async () => {
    const cardId = await create({ url });
    await writeV1(world, "deleteCard", { ...signedIn, params: { cardId } });
    return cardId;
  };

  test("reports the card in Trash and saves nothing", async () => {
    const cardId = await trashLink();
    const saved = await writeV1(world, "createCard", {
      ...signedIn,
      body: { url, trashedDuplicate: "report" },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ cardId, status: "inTrash" });
    expect(saved.body.card).toBeUndefined();
    expect(documents(world, vault.cards)).toHaveLength(1);
  });

  test("restores the card in Trash", async () => {
    const cardId = await trashLink();
    const saved = await writeV1(world, "createCard", {
      ...signedIn,
      body: { url, trashedDuplicate: "restore" },
    });
    expect(saved.body).toMatchObject({
      cardId,
      status: "created",
      resaved: true,
      wasTrashed: true,
    });
    expect(saved.body.card.isDeleted).toBe(false);
  });

  test("refuses a value it doesn't know", async () => {
    const refused = await writeV1(world, "createCard", {
      ...signedIn,
      body: { url, trashedDuplicate: "ignore" },
    });
    expect(refused.status).toBe(400);
  });
});

describe("bulk folder moves", () => {
  const folder = async (body: Record<string, unknown>) => {
    const created = await writeV1(world, "createFolder", { ...signedIn, body });
    expect(created.status).toBe(201);
    return created.body.id as string;
  };

  const bulk = (operation: string, items: Record<string, unknown>[]) =>
    writeV1(world, "bulkCards", { ...signedIn, body: { operation, items } });

  const foldersOf = async (cardId: string) =>
    (await read("getCard", "", { cardId })).body.folderIds;

  test("adds, moves and removes cards", async () => {
    const reading = await folder({ name: "Reading" });
    const later = await folder({ name: "Later" });
    const cardId = await create({ content: "Filed" });

    const added = await bulk("addToFolder", [{ cardId, folderId: reading }]);
    expect(added.body.summary).toMatchObject({ succeeded: 1, failed: 0 });
    expect(await foldersOf(cardId)).toEqual([reading]);

    await bulk("moveToFolder", [
      { cardId, folderId: later, fromFolderId: reading },
    ]);
    expect(await foldersOf(cardId)).toEqual([later]);

    await bulk("removeFromFolder", [{ cardId, folderId: later }]);
    expect(await foldersOf(cardId)).toEqual([]);
  });

  test("won't file cards into a smart folder", async () => {
    const smart = await folder({
      name: "Design",
      kind: "smart",
      query: "#design",
    });
    const cardId = await create({ content: "Filed" });
    const refused = await bulk("addToFolder", [{ cardId, folderId: smart }]);
    expect(refused.body.results[0]).toMatchObject({
      status: "error",
      code: "SMART_FOLDER",
    });
    expect(refused.body.failedIds).toEqual([cardId]);
    const missing = await bulk("addToFolder", [{ cardId }]);
    expect(missing.body.results[0].code).toBe("INVALID_INPUT");
  });
});

describe("analytics", () => {
  const events = () =>
    documents(world, vault.workflowDispatches).filter(
      (row) => row.kind === "analyticsEvent"
    );

  test("the web app's pins are left to the web app to record", async () => {
    const cardId = await create({ content: "Pinned" });
    const before = events().length;
    await writeV1(world, "setCardPinned", {
      ...signedIn,
      params: { cardId },
      body: { isPinned: true },
    });
    await writeV1(world, "markCardDone", { ...signedIn, params: { cardId } });
    expect(events()).toHaveLength(before);
  });
});
