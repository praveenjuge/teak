import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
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

let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

const signedIn = { session: testSession(TEAK_USER) };

const read = (
  operationId: Parameters<typeof callV1>[1],
  params: Record<string, string> = {},
  query = ""
) =>
  callV1(world, operationId, params, `https://api.teakvault.com/v1${query}`, {
    caller: session(),
  });

const create = Effect.fnUntraced(function* (body: Record<string, unknown>) {
  const answer = yield* writeV1(world, "createCard", { ...signedIn, body });
  expect(answer.status).toBe(200);
  return answer.body.cardId as string;
});

describe("Vault setup", () => {
  it.live("running while a new vault's sample cards go in, then ready", () =>
    Effect.gen(function* () {
      expect((yield* read("getVaultSetup")).body).toEqual({
        isProcessing: false,
        status: "ready",
        startedAt: null,
      });
      yield* startVaultSetup(world.stores.vault, 1234);
      expect((yield* read("getVaultSetup")).body).toEqual({
        isProcessing: true,
        status: "running",
        startedAt: 1234,
      });
    })
  );
});

describe("Trash", () => {
  it.live("counts trashed cards and empties them", () =>
    Effect.gen(function* () {
      const kept = yield* create({ content: "kept" });
      for (const content of ["gone a", "gone b"]) {
        const id = yield* create({ content });
        yield* writeV1(world, "deleteCard", {
          ...signedIn,
          params: { cardId: id },
        });
      }
      expect((yield* read("getTrashCount")).body).toEqual({
        count: 2,
        more: false,
      });
      const emptied = yield* writeV1(world, "emptyTrash", signedIn);
      expect(emptied.status).toBe(200);
      expect(emptied.body).toEqual({ count: 2, more: false });
      expect((yield* read("getTrashCount")).body.count).toBe(0);
      expect((yield* read("getCard", { cardId: kept })).status).toBe(200);
    })
  );

  it.live("an empty library hides nothing", () =>
    Effect.gen(function* () {
      expect((yield* read("getHiddenCards", {}, "?view=all")).body).toEqual({
        hidden: false,
      });
    })
  );
});

describe("Hidden cards", () => {
  it.live("a view and a folder say that a hidden tag hides their cards", () =>
    Effect.gen(function* () {
      const folder = yield* writeV1(world, "createFolder", {
        ...signedIn,
        body: { name: "Private" },
      });
      const cardId = yield* create({
        content: "Out of sight",
        tags: ["secret"],
      });
      yield* writeV1(world, "setCardFolders", {
        ...signedIn,
        body: { folderIds: [folder.body.id] },
        params: { cardId },
      });
      const hides = (place: string) =>
        Effect.map(read("getHiddenCards", {}, place), ({ body }) => body);
      expect(yield* hides("?view=all")).toEqual({ hidden: true });
      expect(yield* hides(`?folder=${folder.body.id}`)).toEqual({
        hidden: true,
      });
    })
  );
});

describe("Sites and links", () => {
  it.live("top sites counts the hosts the links come from", () =>
    Effect.gen(function* () {
      yield* create({ url: "https://example.com/a" });
      yield* create({ url: "https://example.com/b" });
      yield* create({ url: "https://other.test/c" });
      const sites = yield* read("listTopSites", {}, "?limit=1");
      expect(sites.status).toBe(200);
      expect(sites.body.items).toEqual([
        { host: "example.com", label: "example.com", count: 2 },
      ]);
    })
  );

  it.live("link targets name each card, and flag one that's gone", () =>
    Effect.gen(function* () {
      const id = yield* create({ content: "Reading list" });
      const targets = yield* read(
        "listCardLinkTargets",
        {},
        `?id=${id}&id=card_missing`
      );
      expect(targets.body.items).toEqual([
        { id, missing: false, title: "Reading list", type: "text" },
        { id: "card_missing", missing: true, title: null, type: null },
      ]);
    })
  );

  it.live("backlinks list the cards that link here", () =>
    Effect.gen(function* () {
      const target = yield* create({ content: "Target" });
      const source = yield* create({
        content: `See [[Target|teak:${target}]]`,
      });
      const backlinks = yield* read("listCardBacklinks", { cardId: target });
      expect(backlinks.status).toBe(200);
      expect(backlinks.body).toMatchObject({
        items: [{ id: source }],
        hasMore: false,
      });
    })
  );

  it.live("a note has no file to download, and no dead link", () =>
    Effect.gen(function* () {
      const id = yield* create({ content: "Just words" });
      expect((yield* read("getCardFileUrl", { cardId: id })).body).toEqual({
        url: null,
      });
      expect((yield* read("getCardLinkCheck", { cardId: id })).body).toEqual({
        check: null,
      });
    })
  );

  it.live("an unknown card has no similar cards to find", () =>
    Effect.gen(function* () {
      expect(
        (yield* read("getCardSimilarSummary", { cardId: "card_missing" })).body
      ).toEqual({ isProcessing: false, status: "unavailable" });
    })
  );

  it.live("undoing an image change that never happened has expired", () =>
    Effect.gen(function* () {
      const id = yield* create({ url: "https://example.com/page" });
      const undo = yield* writeV1(world, "undoCardThumbnail", {
        ...signedIn,
        params: { cardId: id },
        body: { changeId: "change_1" },
      });
      expect(undo.status).toBe(200);
      expect(undo.body.status).toBe("expired");
    })
  );
});

describe("Link pastes", () => {
  it.live("start a paste and read how it goes", () =>
    Effect.gen(function* () {
      const started = yield* writeV1(world, "startLinkPaste", {
        ...signedIn,
        body: { urls: ["https://example.com/1", "https://example.com/2"] },
      });
      expect(started.status).toBe(202);
      const paste = yield* read("getLinkPaste", { pasteId: started.body.id });
      expect(paste.status).toBe(200);
      expect(paste.body).toMatchObject({ total: 2 });
      expect((yield* read("getLinkPaste", { pasteId: newId() })).status).toBe(
        404
      );
    })
  );

  it.live("refuses a body that isn't a list of links", () =>
    Effect.gen(function* () {
      const refused = yield* writeV1(world, "startLinkPaste", {
        ...signedIn,
        body: { urls: "https://example.com" },
      });
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe("INVALID_INPUT");
    })
  );
});

describe("Folders and tags", () => {
  const folder = Effect.fnUntraced(function* (name: string) {
    const created = yield* writeV1(world, "createFolder", {
      ...signedIn,
      body: { name },
    });
    expect(created.status).toBe(201);
    return created.body.id as string;
  });

  it.live("set a card's folders, then delete and restore one", () =>
    Effect.gen(function* () {
      const cardId = yield* create({ content: "Filed" });
      const reading = yield* folder("Reading");
      const set = yield* writeV1(world, "setCardFolders", {
        ...signedIn,
        params: { cardId },
        body: { folderIds: [reading] },
      });
      expect(set.status).toBe(200);
      expect(set.body).toEqual({ folderIds: [reading] });
      yield* writeV1(world, "deleteFolder", {
        ...signedIn,
        params: { folderId: reading },
      });
      const restored = yield* writeV1(world, "restoreFolder", {
        ...signedIn,
        params: { folderId: reading },
      });
      expect(restored.status).toBe(200);
      expect(restored.body).toMatchObject({ id: reading, name: "Reading" });
    })
  );

  it.live("preview counts what a smart folder's search would hold", () =>
    Effect.gen(function* () {
      yield* create({ content: "One", tags: ["design"] });
      yield* create({ content: "Two", tags: ["design"] });
      const preview = yield* read("previewFolderRule", {}, "?q=tag%3Adesign");
      expect(preview.body).toEqual({ matches: 2, capped: false });
    })
  );

  it.live("the tag summary, and the latest tag change", () =>
    Effect.gen(function* () {
      yield* create({ content: "Tagged", tags: ["old"] });
      expect(
        (yield* writeV1(world, "requestTagSummary", signedIn)).status
      ).toBe(204);
      expect((yield* read("getTagSummary")).status).toBe(200);
      expect((yield* read("getLatestTagOperation")).body).toEqual({
        operation: null,
      });
      const renamed = yield* writeV1(world, "renameTag", {
        ...signedIn,
        body: { from: "old", to: "new" },
      });
      const latest = yield* read("getLatestTagOperation");
      expect(latest.body.operation).toMatchObject({
        id: renamed.body.id,
        kind: "rename",
        from: "old",
      });
    })
  );
});
