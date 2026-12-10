import { beforeEach, describe, expect, test } from "bun:test";
import { callV1, session } from "../../test/readCalls";
import {
  newId,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { testSession, writeV1 } from "../../test/writeCalls";
import { startVaultSetup } from "../../vault/setup";

// The `/v1` helpers behind Teak's app screens, as a Teak app's session
// calls them: Trash, top sites, card links, link checks and link pastes.

let world: Scenario;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

const signedIn = { session: testSession(TEAK_USER) };

const read = (
  operationId: Parameters<typeof callV1>[1],
  params: Record<string, string> = {},
  query = ""
) =>
  callV1(world, operationId, params, `https://api.teakvault.com/v1${query}`, {
    caller: session(),
  });

const create = async (body: Record<string, unknown>) => {
  const answer = await writeV1(world, "createCard", { ...signedIn, body });
  expect(answer.status).toBe(200);
  return answer.body.cardId as string;
};

describe("Vault setup", () => {
  test("running while a new vault's sample cards go in, then ready", async () => {
    expect((await read("getVaultSetup")).body).toEqual({
      status: "ready",
      startedAt: null,
    });
    startVaultSetup(world.stores.vault, 1234);
    expect((await read("getVaultSetup")).body).toEqual({
      status: "running",
      startedAt: 1234,
    });
  });
});

describe("Trash", () => {
  test("counts trashed cards and empties them", async () => {
    const kept = await create({ content: "kept" });
    for (const content of ["gone a", "gone b"]) {
      const id = await create({ content });
      await writeV1(world, "deleteCard", {
        ...signedIn,
        params: { cardId: id },
      });
    }
    expect((await read("getTrashCount")).body).toEqual({
      count: 2,
      more: false,
    });
    const emptied = await writeV1(world, "emptyTrash", signedIn);
    expect(emptied.status).toBe(200);
    expect(emptied.body).toEqual({ count: 2, more: false });
    expect((await read("getTrashCount")).body.count).toBe(0);
    expect((await read("getCard", { cardId: kept })).status).toBe(200);
  });

  test("an empty library hides nothing", async () => {
    expect((await read("getHiddenCards", {}, "?view=all")).body).toEqual({
      hidden: false,
    });
  });
});

describe("Sites and links", () => {
  test("top sites counts the hosts the links come from", async () => {
    await create({ url: "https://example.com/a" });
    await create({ url: "https://example.com/b" });
    await create({ url: "https://other.test/c" });
    const sites = await read("listTopSites", {}, "?limit=1");
    expect(sites.status).toBe(200);
    expect(sites.body.items).toEqual([
      { host: "example.com", label: "example.com", count: 2 },
    ]);
  });

  test("link targets name each card, and flag one that's gone", async () => {
    const id = await create({ content: "Reading list" });
    const targets = await read(
      "listCardLinkTargets",
      {},
      `?id=${id}&id=card_missing`
    );
    expect(targets.body.items).toEqual([
      { id, missing: false, title: "Reading list", type: "text" },
      { id: "card_missing", missing: true, title: null, type: null },
    ]);
  });

  test("backlinks list the cards that link here", async () => {
    const target = await create({ content: "Target" });
    const source = await create({ content: `See [[Target|teak:${target}]]` });
    const backlinks = await read("listCardBacklinks", { cardId: target });
    expect(backlinks.status).toBe(200);
    expect(backlinks.body).toMatchObject({
      items: [{ id: source }],
      hasMore: false,
    });
  });

  test("a note has no file to download, and no dead link", async () => {
    const id = await create({ content: "Just words" });
    expect((await read("getCardFileUrl", { cardId: id })).body).toEqual({
      url: null,
    });
    expect((await read("getCardLinkCheck", { cardId: id })).body).toEqual({
      check: null,
    });
  });

  test("an unknown card has no similar cards to find", async () => {
    expect(
      (await read("getCardSimilarSummary", { cardId: "card_missing" })).body
    ).toEqual({ status: "unavailable" });
  });

  test("undoing an image change that never happened has expired", async () => {
    const id = await create({ url: "https://example.com/page" });
    const undo = await writeV1(world, "undoCardThumbnail", {
      ...signedIn,
      params: { cardId: id },
      body: { changeId: "change_1" },
    });
    expect(undo.status).toBe(200);
    expect(undo.body.status).toBe("expired");
  });
});

describe("Link pastes", () => {
  test("start a paste and read how it goes", async () => {
    const started = await writeV1(world, "startLinkPaste", {
      ...signedIn,
      body: { urls: ["https://example.com/1", "https://example.com/2"] },
    });
    expect(started.status).toBe(202);
    const paste = await read("getLinkPaste", { pasteId: started.body.id });
    expect(paste.status).toBe(200);
    expect(paste.body).toMatchObject({ total: 2 });
    expect((await read("getLinkPaste", { pasteId: newId() })).status).toBe(404);
  });

  test("refuses a body that isn't a list of links", async () => {
    const refused = await writeV1(world, "startLinkPaste", {
      ...signedIn,
      body: { urls: "https://example.com" },
    });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("INVALID_INPUT");
  });
});

describe("Folders and tags", () => {
  const folder = async (name: string) => {
    const created = await writeV1(world, "createFolder", {
      ...signedIn,
      body: { name },
    });
    expect(created.status).toBe(201);
    return created.body.id as string;
  };

  test("set a card's folders, then delete and restore one", async () => {
    const cardId = await create({ content: "Filed" });
    const reading = await folder("Reading");
    const set = await writeV1(world, "setCardFolders", {
      ...signedIn,
      params: { cardId },
      body: { folderIds: [reading] },
    });
    expect(set.status).toBe(200);
    expect(set.body).toEqual({ folderIds: [reading] });
    await writeV1(world, "deleteFolder", {
      ...signedIn,
      params: { folderId: reading },
    });
    const restored = await writeV1(world, "restoreFolder", {
      ...signedIn,
      params: { folderId: reading },
    });
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({ id: reading, name: "Reading" });
  });

  test("preview counts what a smart folder's search would hold", async () => {
    await create({ content: "One", tags: ["design"] });
    await create({ content: "Two", tags: ["design"] });
    const preview = await read("previewFolderRule", {}, "?q=tag%3Adesign");
    expect(preview.body).toEqual({ matches: 2, capped: false });
  });

  test("the tag summary, and the latest tag change", async () => {
    await create({ content: "Tagged", tags: ["old"] });
    expect((await writeV1(world, "requestTagSummary", signedIn)).status).toBe(
      204
    );
    expect((await read("getTagSummary")).status).toBe(200);
    expect((await read("getLatestTagOperation")).body).toEqual({
      operation: null,
    });
    const renamed = await writeV1(world, "renameTag", {
      ...signedIn,
      body: { from: "old", to: "new" },
    });
    const latest = await read("getLatestTagOperation");
    expect(latest.body.operation).toMatchObject({
      id: renamed.body.id,
      kind: "rename",
      from: "old",
    });
  });
});
