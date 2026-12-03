import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
} from "../../test/vaultScenario";
import * as common from "../search/common";
import { serveRead } from "../serve";

// The limits a large account reaches on `/v1/cards`, answered as Convex
// answers them: a listing reads at most 100 rows a scan, so filters the
// index doesn't cover can come back empty with a cursor; a keyword search
// whose read fills Convex's 1,024-result cap without enough matches, and a
// tag past 4,096 rows, are "too broad"; and a shuffle cursor only Convex
// writes is refused.

let world: Scenario;
let saved = 1_000_000;

const card = (fields: Record<string, unknown>) => {
  saved += 1000;
  return doc("cards", {
    userId: TEAK_USER,
    type: "link",
    createdAt: saved,
    savedAt: saved,
    updatedAt: saved,
    content: "a link",
    ...fields,
  });
};

const searchDocument = (of: ReturnType<typeof card>) =>
  doc("cardSearchDocuments", {
    cardId: of._id,
    userId: TEAK_USER,
    searchableText: of.content,
    type: of.type,
    sourceUpdatedAt: of.updatedAt,
    cardCreatedAt: of.createdAt,
    cardSavedAt: of.savedAt,
    cardCreationTime: of._creationTime,
  });

const folder = doc("folders", {
  userId: TEAK_USER,
  name: "Mixed",
  nameKey: "mixed",
  kind: "manual",
  createdAt: 1,
  updatedAt: 1,
});
// Oldest first: three images, then 120 newer links, all in the folder.
const inFolder = { folderIds: [folder._id] };
const images = [1, 2, 3].map(() =>
  card({ type: "image", content: "photo", ...inFolder })
);
const links = Array.from({ length: 120 }, () => card(inFolder));
// 1,030 older notes about tomatoes, all saved before `LATE`.
const notes = Array.from({ length: 1030 }, (_, index) => {
  saved -= 3000;
  return card({ type: "text", content: `tomato note ${index}` });
});
const LATE = 1_000_000 + 1000 * 200;

beforeAll(async () => {
  world = await scenario();
  await world.put("cards", [...images, ...links, ...notes]);
  await world.put("cardSearchDocuments", notes.map(searchDocument));
  await world.put("folders", [folder]);
  await world.put(
    "folderCards",
    [...images, ...links].map((entry) =>
      doc("folderCards", {
        folderId: folder._id,
        cardId: entry._id,
        userId: TEAK_USER,
        type: entry.type,
        cardCreatedAt: entry.createdAt,
        cardSavedAt: entry.savedAt,
        addedAt: entry.savedAt,
      })
    )
  );
  // A tag on more rows than a search may read, on cards no longer there.
  await world.put(
    "cardSearchTags",
    Array.from({ length: 4100 }, (_, index) =>
      doc("cardSearchTags", {
        cardId: `k_missing_${index}`,
        userId: TEAK_USER,
        tag: "bulk",
        type: "link",
        cardCreatedAt: index,
        cardSavedAt: index,
        sourceUpdatedAt: index,
        syncGeneration: 1,
      })
    )
  );
});

const listCards = async (query: string) => {
  const answer = await serveRead(world.stores, world.env, {
    kind: "v1",
    operationId: "listCards",
    params: {},
    teakUserId: TEAK_USER,
    url: `https://api.teak.test/v1/cards?${query}`,
  });
  return {
    status: answer.status,
    body: JSON.parse(answer.body) as {
      code?: string;
      error?: string;
      items: { id: string }[];
      pageInfo: { hasMore: boolean; nextCursor: string | null };
    },
  };
};

const ids = (items: { id: string }[]) => items.map((item) => item.id);
const imageIds = images.map((entry) => entry._id).reverse();

const TOO_BROAD = {
  code: "INVALID_INPUT",
  error: "Search is too broad. Add a type or date filter.",
};

describe("a listing reads at most 100 rows a scan", () => {
  test("a filter the index doesn't cover answers an empty page with a cursor", async () => {
    const first = await listCards("archived=include&type=image");
    expect(first.body.items).toEqual([]);
    expect(first.body.pageInfo.hasMore).toBe(true);
    const cursor = encodeURIComponent(first.body.pageInfo.nextCursor ?? "");
    const next = await listCards(
      `archived=include&type=image&cursor=${cursor}`
    );
    expect(ids(next.body.items)).toEqual(imageIds);
    // That scan read 100 rows too, so older notes may still hold images.
    expect(next.body.pageInfo.hasMore).toBe(true);
  });

  test("a type the index covers reads only that type's rows", async () => {
    const { body } = await listCards("type=image");
    expect(ids(body.items)).toEqual(imageIds);
    expect(body.pageInfo.hasMore).toBe(false);
  });

  test("a folder's rows filter types the same way", async () => {
    const first = await listCards(`folder=${folder._id}&type=image`);
    expect(first.body.items).toEqual([]);
    expect(first.body.pageInfo.hasMore).toBe(true);
    const cursor = encodeURIComponent(first.body.pageInfo.nextCursor ?? "");
    const next = await listCards(
      `folder=${folder._id}&type=image&cursor=${cursor}`
    );
    expect(ids(next.body.items)).toEqual(imageIds);
    expect(next.body.pageInfo).toEqual({ hasMore: false, nextCursor: null });
  });
});

describe("searches past Convex's read budgets are too broad", () => {
  test("a keyword read that fills 1,024 results without enough matches", async () => {
    expect(
      await listCards(`q=tomato&mode=keyword&createdAfter=${LATE}`)
    ).toEqual({ status: 400, body: TOO_BROAD as never });
  });

  test("a keyword search with matches to spare still answers", async () => {
    const { status, body } = await listCards("q=tomato&mode=keyword&limit=5");
    expect(status).toBe(200);
    expect(body.items).toHaveLength(5);
    expect(body.pageInfo.hasMore).toBe(true);
  });

  test("a tag read past 4,096 rows", async () => {
    expect(await listCards("tag=bulk")).toEqual({
      status: 400,
      body: TOO_BROAD as never,
    });
  });
});

describe("shuffle cursors", () => {
  const invalid = {
    status: 400,
    body: {
      code: "INVALID_INPUT",
      error: "Query parameter `cursor` is invalid",
    },
  };
  const shuffleCursor = (position: unknown) =>
    encodeURIComponent(
      btoa(JSON.stringify({ mode: "shuffle", seed: 5, position }))
    );

  test("refuses a walk cursor only Convex writes", async () => {
    for (const position of [
      { segment: 1, page: null },
      { segment: 0, page: "a-convex-paginate-cursor" },
    ]) {
      expect(
        await listCards(
          `sort=shuffle&shuffleSeed=5&cursor=${shuffleCursor(position)}`
        )
      ).toEqual(invalid as never);
    }
  });

  test("continues from its own cursor through every card once", async () => {
    const seen: string[] = [];
    let cursor = "";
    for (let read = 0; read < 200; read += 1) {
      const { status, body } = await listCards(
        `sort=shuffle&shuffleSeed=5&limit=100&type=image&type=link${cursor}`
      );
      expect(status).toBe(200);
      seen.push(...ids(body.items));
      if (!body.pageInfo.nextCursor) {
        break;
      }
      cursor = `&cursor=${encodeURIComponent(body.pageInfo.nextCursor)}`;
    }
    expect(seen).toHaveLength(images.length + links.length);
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe("a listing's words read file text", () => {
  // Convex runs each scan window as its own query, so each window has its
  // own 2 MiB budget for the text a query's words read.
  test("with a fresh budget for each scan window, as Convex's", async () => {
    const own = await scenario();
    const big = (content: string) =>
      card({ type: "text", content, aiTranscriptCharCount: 1_200_000 });
    const filler = () => card({ type: "text", content: "filler" });
    // Newest first: one big card, 99 fillers, then another, then 5 more.
    saved = 5_000_000;
    const older = [filler(), filler(), filler(), filler(), filler()];
    const second = big("second transcript");
    const middle = Array.from({ length: 99 }, filler);
    const first = big("first transcript");
    await own.put("cards", [...older, second, ...middle, first]);
    await own.put(
      "cardSearchDocuments",
      [first, second].map((entry) => ({
        ...searchDocument(entry),
        searchableText: `${entry.content} about tomato`,
      }))
    );
    const answer = await serveRead(own.stores, own.env, {
      kind: "v1",
      operationId: "listCards",
      params: {},
      teakUserId: TEAK_USER,
      url: "https://api.teak.test/v1/cards?q=-tomato&limit=100",
    });
    const found = ids(JSON.parse(answer.body).items);
    expect(found).toHaveLength(100);
    expect(found).not.toContain(first._id);
    expect(found).not.toContain(second._id);
  });
});

describe("a tag's cards", () => {
  test("load as the walk reaches them, not the whole range at once", async () => {
    const own = await scenario();
    saved = 9_000_000;
    const tagged = Array.from({ length: 300 }, () =>
      card({ type: "text", content: "tagged", tags: ["many"] })
    );
    await own.put("cards", tagged);
    await own.put(
      "cardSearchTags",
      tagged.map((entry) =>
        doc("cardSearchTags", {
          cardId: entry._id,
          userId: TEAK_USER,
          tag: "many",
          type: "text",
          cardCreatedAt: entry.createdAt,
          cardSavedAt: entry.savedAt,
          sourceUpdatedAt: entry.updatedAt,
          syncGeneration: 1,
        })
      )
    );
    const loads = spyOn(common, "loadCardMap");
    try {
      const answer = await serveRead(own.stores, own.env, {
        kind: "v1",
        operationId: "listCards",
        params: {},
        teakUserId: TEAK_USER,
        url: "https://api.teak.test/v1/cards?tag=many&limit=1",
      });
      const { items, pageInfo } = JSON.parse(answer.body);
      expect(ids(items)).toEqual([tagged.at(-1)?._id]);
      expect(pageInfo.hasMore).toBe(true);
      const loadedIds = loads.mock.calls.reduce(
        (total, [, cardIds]) => total + cardIds.length,
        0
      );
      expect(loadedIds).toBeLessThan(100);
    } finally {
      loads.mockRestore();
    }
  });
});
