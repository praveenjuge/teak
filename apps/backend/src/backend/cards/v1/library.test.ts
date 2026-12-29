import { setSystemTime } from "bun:test";
import { filesCardKeyPrefix } from "@teak/shared/files/storage";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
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
  query = "",
  params: Record<string, string> = {}
) =>
  callV1(world, operationId, params, `https://api.teakvault.com/v1${query}`, {
    caller: session(),
  });

const create = Effect.fnUntraced(function* (body: Record<string, unknown>) {
  const answer = yield* writeV1(world, "createCard", { ...signedIn, body });
  expect(answer.status).toBe(200);
  return answer.body.cardId as string;
});

const library = (query: string) =>
  read("listLibraryCards", `/cards/library${query}`);

describe("the library grid", () => {
  it.live(
    "a grid preview sends an excerpt without changing full reads or search",
    () =>
      Effect.gen(function* () {
        const content = `${"Long note. ".repeat(160)}tailmarker`;
        const id = yield* create({ content });
        const preview = yield* library("?gridPreview=true");
        const [tile] = preview.body.items;
        expect(preview.status).toBe(200);
        expect(tile).toMatchObject({ id, contentIsExcerpt: true });
        expect(tile.content.length).toBeLessThan(content.length);
        expect(tile).not.toHaveProperty("notes");
        expect(
          (yield* library("?q=tailmarker&gridPreview=true")).body.items[0]
            .content
        ).toBe(content);
        expect(
          (yield* read("getCard", `/cards/${id}`, { cardId: id })).body.content
        ).toBe(content);
      })
  );

  it.live(
    "a grid preview carries a word tile's plain text for the web app",
    () =>
      Effect.gen(function* () {
        const id = yield* create({
          content: "# Groceries\n\n**Oat** milk, _lemons_",
        });
        const [tile] = (yield* library("?gridPreview=true")).body.items;
        expect(tile).toMatchObject({
          id,
          tileText: {
            body: "Oat milk, lemons",
            heading: "Groceries",
            title: "Groceries",
          },
        });
        const [full] = (yield* library("")).body.items;
        expect(full).not.toHaveProperty("tileText");
      })
  );

  it.live("the grid's first page shows a write made after it was read", () =>
    Effect.gen(function* () {
      const ids = (page: { body: { items: { id: string }[] } }) =>
        page.body.items.map((item) => item.id);
      const first = yield* create({ content: "First note" });
      expect(ids(yield* library("?gridPreview=true"))).toEqual([first]);
      expect(ids(yield* library("?gridPreview=true"))).toEqual([first]);
      const second = yield* create({ content: "Second note" });
      expect(ids(yield* library("?gridPreview=true"))).toEqual([second, first]);
      yield* writeV1(world, "deleteCard", {
        ...signedIn,
        params: { cardId: second },
      });
      expect(ids(yield* library("?gridPreview=true"))).toEqual([first]);
    })
  );

  it.live("every page of a grid preview is in the grid's shape", () =>
    Effect.gen(function* () {
      const content = `${"Long note. ".repeat(160)}pagemarker`;
      const older = yield* create({ content, notes: "private note" });
      yield* create({ content: "Newer note" });
      const first = yield* library("?gridPreview=true&limit=1");
      expect(first.body.pageInfo.hasMore).toBe(true);
      const second = yield* library(
        `?gridPreview=true&limit=1&cursor=${encodeURIComponent(first.body.pageInfo.nextCursor)}`
      );
      const [tile] = second.body.items;
      expect(tile).toMatchObject({ id: older, contentIsExcerpt: true });
      expect(tile.content.length).toBeLessThan(content.length);
      expect(tile).not.toHaveProperty("notes");
    })
  );

  it.live("pages the grid's search, each card in the list shape", () =>
    Effect.gen(function* () {
      const first = yield* create({ content: "Alpha note", tags: ["keep"] });
      const second = yield* create({ content: "Beta note" });
      yield* create({ content: "Gamma", tags: ["keep"] });

      const page = yield* library("?limit=2");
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
      const next = yield* library(
        `?limit=2&cursor=${encodeURIComponent(page.body.pageInfo.nextCursor)}`
      );
      expect(next.body.items.map((card: { id: string }) => card.id)).toEqual([
        first,
      ]);
      expect(next.body.pageInfo).toEqual({ hasMore: false, nextCursor: null });

      const words = yield* library("?q=note&sort=oldest");
      expect(words.body.items.map((card: { id: string }) => card.id)).toEqual([
        first,
        second,
      ]);
      const tagged = yield* library("?tag=keep&type=text&type=link");
      expect(tagged.body.items).toHaveLength(2);
    })
  );

  it.live("suggests a spelling only when no card holds the words", () =>
    Effect.gen(function* () {
      yield* create({ content: "Kestrel nesting boxes" });
      const typo = yield* library("?q=kestral");
      expect(typo.body.items).toEqual([]);
      expect(typo.body.didYouMean).toBe("kestrel");
      expect((yield* library("?q=kestrel")).body.didYouMean).toBeUndefined();
      expect((yield* library("?q=zebra")).body.didYouMean).toBeUndefined();
      expect(
        (yield* library("?q=kestral&type=link")).body.didYouMean
      ).toBeUndefined();
    })
  );

  it.live("leaves out pinned cards, and lists Trash on its own", () =>
    Effect.gen(function* () {
      const pinned = yield* create({ content: "Pinned" });
      const trashed = yield* create({ content: "Trashed" });
      const kept = yield* create({ content: "Kept" });
      yield* writeV1(world, "setCardPinned", {
        ...signedIn,
        params: { cardId: pinned },
        body: { isPinned: true },
      });
      yield* writeV1(world, "deleteCard", {
        ...signedIn,
        params: { cardId: trashed },
      });
      const grid = yield* library("?excludePinned=true");
      expect(grid.body.items.map((card: { id: string }) => card.id)).toEqual([
        kept,
      ]);
      const trash = yield* library("?trashed=true");
      expect(trash.body.items).toMatchObject([
        { id: trashed, isDeleted: true },
      ]);
    })
  );

  it.live("refuses a filter it doesn't know", () =>
    Effect.gen(function* () {
      const refused = yield* library("?archived=sometimes");
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe("INVALID_INPUT");
    })
  );

  it.live("a folder there isn't holds no cards", () =>
    Effect.gen(function* () {
      yield* world.put("cards", [
        doc("cards", {
          type: "text",
          content: "A note",
          createdAt: 1,
          updatedAt: 1,
        }),
      ]);
      expect((yield* library("")).body.items).toHaveLength(1);
      expect((yield* library("?folder=nope")).body.items).toEqual([]);
    })
  );

  it.live("meaning and Best match skip a search with no words", () =>
    Effect.gen(function* () {
      const meaning = yield* writeV1(world, "requestLibraryMeaning", {
        ...signedIn,
        body: { q: "#design" },
      });
      expect(meaning.status).toBe(200);
      expect(meaning.body).toEqual({ outcome: "skipped" });
      const relevance = yield* writeV1(world, "requestLibraryRelevance", {
        ...signedIn,
        body: { sort: "relevance", type: ["link"] },
      });
      expect(relevance.body).toEqual({ outcome: "skipped" });
      const candidates = yield* writeV1(world, "requestLibraryRelevance", {
        ...signedIn,
        body: { sort: "relevance", q: "cozy", mode: "keyword" },
      });
      expect(candidates.status).toBe(200);
      expect(candidates.body).toEqual({ outcome: "skipped" });
      const refused = yield* writeV1(world, "requestLibraryMeaning", {
        ...signedIn,
        body: { searchQuery: "cozy" },
      });
      expect(refused.status).toBe(400);
    })
  );
});

describe("media links", () => {
  const prefix = filesCardKeyPrefix("", TEAK_USER);
  const thumbnail = `${prefix}/k1/thumbnail/a.webp`;

  const putImage = Effect.fnUntraced(function* () {
    const card = doc("cards", {
      type: "image",
      content: "",
      createdAt: 1,
      updatedAt: 1,
      thumbnailKey: thumbnail,
    });
    yield* world.put("cards", [card]);
    return card.id;
  });

  const refresh = (cardId: string, body: Record<string, unknown>) =>
    writeV1(world, "refreshCardMediaUrl", {
      ...signedIn,
      params: { cardId },
      body,
    });

  it.live("signs a fresh link from the link that expired", () =>
    Effect.gen(function* () {
      const cardId = yield* putImage();
      const object = yield* refresh(cardId, { key: thumbnail });
      expect(object.body.url).toStartWith(
        `${world.env.FILES_BASE}/${thumbnail}`
      );
      const again = yield* refresh(cardId, { url: object.body.url });
      expect(again.status).toBe(200);
      expect(again.body.url).toStartWith(
        `${world.env.FILES_BASE}/${thumbnail}`
      );

      const grid = yield* refresh(cardId, {
        key: thumbnail,
        rendition: "grid",
      });
      expect(grid.body.url).toContain("/grid/");
      const gridAgain = yield* refresh(cardId, { url: grid.body.url });
      expect(gridAgain.body.url).toContain("/grid/");
    })
  );

  it.live("gives a GIF the grid's light copy of itself as its thumbnail", () =>
    Effect.gen(function* () {
      const fileKey = `${prefix}/k1/file/cat.gif`;
      const file = (mimeType: string) =>
        doc("cards", {
          type: "video",
          content: "",
          createdAt: 1,
          updatedAt: 1,
          fileKey,
          fileMetadata: { fileName: "cat", fileSize: 9, mimeType },
        });
      const gif = file("image/gif");
      const video = file("video/mp4");
      yield* world.put("cards", [gif, video]);
      const card = (cardId: string) => read("getCard", "", { cardId });
      const shown = yield* card(gif.id);
      expect(shown.body.thumbnailUrl).toContain("/grid/");
      expect(shown.body.thumbnailUrl).toContain(encodeURIComponent(fileKey));
      expect((yield* card(video.id)).body.thumbnailUrl ?? null).toBeNull();
    })
  );

  it.live("refuses a link that isn't one of the card's files", () =>
    Effect.gen(function* () {
      const cardId = yield* putImage();
      expect(
        (yield* refresh(cardId, { url: `https://elsewhere.test/${thumbnail}` }))
          .status
      ).toBe(400);
      expect(
        (yield* refresh(cardId, {
          url: `${world.env.FILES_BASE}/${prefix}/k1/other.webp`,
        })).status
      ).toBe(404);
      expect((yield* refresh(cardId, {})).status).toBe(400);
      expect(
        (yield* refresh(cardId, { key: thumbnail, url: thumbnail })).status
      ).toBe(400);
    })
  );
});

describe("saving a link that's in Trash", () => {
  const url = "https://example.com/trashed";

  const trashLink = Effect.fnUntraced(function* () {
    const cardId = yield* create({ url });
    yield* writeV1(world, "deleteCard", { ...signedIn, params: { cardId } });
    return cardId;
  });

  it.live("reports the card in Trash and saves nothing", () =>
    Effect.gen(function* () {
      const cardId = yield* trashLink();
      const saved = yield* writeV1(world, "createCard", {
        ...signedIn,
        body: { url, trashedDuplicate: "report" },
      });
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ cardId, status: "inTrash" });
      expect(saved.body.card).toBeUndefined();
      expect(documents(world, vault.cards)).toHaveLength(1);
    })
  );

  it.live("restores the card in Trash", () =>
    Effect.gen(function* () {
      const cardId = yield* trashLink();
      const saved = yield* writeV1(world, "createCard", {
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
    })
  );

  it.live("refuses a value it doesn't know", () =>
    Effect.gen(function* () {
      const refused = yield* writeV1(world, "createCard", {
        ...signedIn,
        body: { url, trashedDuplicate: "ignore" },
      });
      expect(refused.status).toBe(400);
    })
  );
});

describe("bulk folder moves", () => {
  const folder = Effect.fnUntraced(function* (body: Record<string, unknown>) {
    const created = yield* writeV1(world, "createFolder", {
      ...signedIn,
      body,
    });
    expect(created.status).toBe(201);
    return created.body.id as string;
  });

  const bulk = (operation: string, items: Record<string, unknown>[]) =>
    writeV1(world, "bulkCards", { ...signedIn, body: { operation, items } });

  const foldersOf = Effect.fnUntraced(function* (cardId: string) {
    return (yield* read("getCard", "", { cardId })).body.folderIds;
  });

  it.live("adds, moves and removes cards", () =>
    Effect.gen(function* () {
      const reading = yield* folder({ name: "Reading" });
      const later = yield* folder({ name: "Later" });
      const cardId = yield* create({ content: "Filed" });

      const added = yield* bulk("addToFolder", [{ cardId, folderId: reading }]);
      expect(added.body.summary).toMatchObject({ succeeded: 1, failed: 0 });
      expect(yield* foldersOf(cardId)).toEqual([reading]);

      yield* bulk("moveToFolder", [
        { cardId, folderId: later, fromFolderId: reading },
      ]);
      expect(yield* foldersOf(cardId)).toEqual([later]);

      yield* bulk("removeFromFolder", [{ cardId, folderId: later }]);
      expect(yield* foldersOf(cardId)).toEqual([]);
    })
  );

  it.live("won't file cards into a smart folder", () =>
    Effect.gen(function* () {
      const smart = yield* folder({
        name: "Design",
        kind: "smart",
        query: "#design",
      });
      const cardId = yield* create({ content: "Filed" });
      const refused = yield* bulk("addToFolder", [{ cardId, folderId: smart }]);
      expect(refused.body.results[0]).toMatchObject({
        status: "error",
        code: "SMART_FOLDER",
      });
      expect(refused.body.failedIds).toEqual([cardId]);
      const missing = yield* bulk("addToFolder", [{ cardId }]);
      expect(missing.body.results[0].code).toBe("INVALID_INPUT");
    })
  );
});

describe("analytics", () => {
  const events = () =>
    documents(world, vault.workflowDispatches).filter(
      (row) => row.kind === "analyticsEvent"
    );

  it.live("the web app's pins are left to the web app to record", () =>
    Effect.gen(function* () {
      const cardId = yield* create({ content: "Pinned" });
      const before = events().length;
      yield* writeV1(world, "setCardPinned", {
        ...signedIn,
        params: { cardId },
        body: { isPinned: true },
      });
      yield* writeV1(world, "markCardDone", {
        ...signedIn,
        params: { cardId },
      });
      expect(events()).toHaveLength(before);
    })
  );
});

describe("the new sorts", () => {
  afterEach(() => {
    setSystemTime();
  });

  const at = (time: number) => setSystemTime(new Date(time));
  const ids = (page: { body: { items: { id: string }[] } }) =>
    page.body.items.map((card) => card.id);

  it.live(
    "orders by title, site, last edit and last open, paging by position",
    () =>
      Effect.gen(function* () {
        at(1_000_000);
        const banana = yield* create({ content: "banana bread" });
        at(1_001_000);
        const cherry10 = yield* create({ content: "cherry 10" });
        at(1_002_000);
        const zeta = yield* create({ url: "https://zeta.example/a" });
        at(1_003_000);
        const apple = yield* create({ content: "Ápple pie" });
        at(1_004_000);
        const alpha = yield* create({ url: "https://alpha.example/b" });
        at(1_005_000);
        const cherry9 = yield* create({ content: "cherry 9" });

        const titles = yield* library("?sort=title&type=text");
        expect(ids(titles)).toEqual([apple, banana, cherry9, cherry10]);

        expect(ids(yield* library("?sort=site"))).toEqual([
          alpha,
          zeta,
          cherry9,
          apple,
          cherry10,
          banana,
        ]);

        at(1_010_000);
        yield* writeV1(world, "updateCard", {
          ...signedIn,
          params: { cardId: banana },
          body: { notes: "family recipe" },
        });
        expect(
          ids(yield* library("?sort=updated&type=text")).slice(0, 1)
        ).toEqual([banana]);

        at(1_020_000);
        const notifications: string[] = [];
        const observed = {
          ...world,
          writeStores: {
            ...world.writeStores,
            vault: {
              ...world.writeStores.vault,
              changed: (name: string) => notifications.push(name),
            },
          },
        };
        const opened = yield* writeV1(observed, "recordCardOpened", {
          ...signedIn,
          params: { cardId: cherry10 },
        });
        expect(opened.status).toBe(204);
        expect(notifications).toContain("card_opens");
        expect(notifications).not.toContain("cards");
        const row = documents(world, vault.cards).find(
          (card) => card.id === cherry10
        );
        expect(row).toMatchObject({
          openedAt: 1_020_000,
          updatedAt: 1_001_000,
        });
        at(1_030_000);
        yield* writeV1(world, "recordCardOpened", {
          ...signedIn,
          params: { cardId: apple },
        });
        const byOpen = yield* library("?sort=opened&type=text&limit=3");
        expect(ids(byOpen)).toEqual([apple, cherry10, cherry9]);
        const rest = yield* library(
          `?sort=opened&type=text&limit=3&cursor=${encodeURIComponent(byOpen.body.pageInfo.nextCursor)}`
        );
        expect(ids(rest)).toEqual([banana]);
        expect(rest.body.pageInfo).toEqual({
          hasMore: false,
          nextCursor: null,
        });

        expect(ids(yield* library("?q=cherry&sort=title"))).toEqual([
          cherry9,
          cherry10,
        ]);
      })
  );

  it.live(
    "the public list sorts the same, and a cursor keeps to its sort",
    () =>
      Effect.gen(function* () {
        at(1_000_000);
        const second = yield* create({ content: "beta" });
        at(1_001_000);
        const first = yield* create({ content: "alpha" });
        at(1_002_000);
        const third = yield* create({ content: "gamma" });
        const list = (query: string) => read("listCards", `/cards${query}`);
        const page = yield* list("?sort=title&limit=2");
        expect(page.status).toBe(200);
        expect(ids(page)).toEqual([first, second]);
        const cursor = encodeURIComponent(page.body.pageInfo.nextCursor);
        expect(
          ids(yield* list(`?sort=title&limit=2&cursor=${cursor}`))
        ).toEqual([third]);
        const crossed = yield* list(`?sort=site&limit=2&cursor=${cursor}`);
        expect(crossed.status).toBe(400);
        expect((yield* list("?sort=sideways")).status).toBe(400);
      })
  );

  it.live(
    "a write shows in the next page of a sorted list it already read",
    () =>
      Effect.gen(function* () {
        const beta = yield* create({ content: "beta" });
        const gamma = yield* create({ content: "gamma" });
        for (const path of ["/cards", "/cards/library"]) {
          const operation =
            path === "/cards" ? "listCards" : "listLibraryCards";
          expect(
            ids(yield* read(operation, `${path}?sort=title&type=text`))
          ).toEqual(expect.arrayContaining([beta, gamma]));
        }
        const alpha = yield* create({ content: "alpha" });
        yield* writeV1(world, "deleteCard", {
          ...signedIn,
          params: { cardId: gamma },
        });
        for (const path of ["/cards", "/cards/library"]) {
          const operation =
            path === "/cards" ? "listCards" : "listLibraryCards";
          const page = yield* read(
            operation,
            `${path}?sort=title&type=text&limit=1`
          );
          expect(ids(page)).toEqual([alpha]);
          const cursor = encodeURIComponent(page.body.pageInfo.nextCursor);
          expect(
            ids(
              yield* read(
                operation,
                `${path}?sort=title&type=text&cursor=${cursor}`
              )
            )
          ).toEqual([beta]);
        }
      })
  );

  it.live("records an open only for a card outside Trash", () =>
    Effect.gen(function* () {
      const id = yield* create({ content: "Trashed soon" });
      yield* writeV1(world, "deleteCard", {
        ...signedIn,
        params: { cardId: id },
      });
      const refused = yield* writeV1(world, "recordCardOpened", {
        ...signedIn,
        params: { cardId: id },
      });
      expect(refused.status).toBe(404);
    })
  );
});
