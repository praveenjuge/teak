import { beforeAll, describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { serveRead } from "../../reads/serve";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
} from "../../test/vaultScenario";

// The limits a large account reaches on `/v1/cards`: a listing reads at
// most 100 rows a scan, so filters the index doesn't cover can come back
// empty with a cursor; a keyword search whose read fills the 1,024-result
// cap without enough matches, and a tag past 4,096 rows, are "too broad";
// and a shuffle cursor the backend didn't write is refused.

let world: Scenario;
let saved = 1_000_000;

const card = (fields: Record<string, unknown>) => {
  saved += 1000;
  return doc("cards", {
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
    searchableText: of.content,
    type: of.type,
    sourceUpdatedAt: of.updatedAt,
    cardCreatedAt: of.createdAt,
    cardSavedAt: of.savedAt,
    cardCreationTime: of._creationTime,
  });

const folder = doc("folders", {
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

beforeAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("cards", [...images, ...links, ...notes]);
      yield* world.put("cardSearchDocuments", notes.map(searchDocument));
      yield* world.put("folders", [folder]);
      yield* world.put(
        "folderCards",
        [...images, ...links].map((entry) =>
          doc("folderCards", {
            folderId: folder._id,
            cardId: entry._id,
            type: entry.type,
            cardCreatedAt: entry.createdAt,
            cardSavedAt: entry.savedAt,
            addedAt: entry.savedAt,
          })
        )
      );
      yield* world.put(
        "cardSearchTags",
        Array.from({ length: 4100 }, (_, index) =>
          doc("cardSearchTags", {
            cardId: `k_missing_${index}`,
            tag: "bulk",
            type: "link",
            cardCreatedAt: index,
            cardSavedAt: index,
            sourceUpdatedAt: index,
          })
        )
      );
    })
  )
);

const listCards = Effect.fnUntraced(function* (query: string) {
  const answer = yield* Effect.promise(() =>
    serveRead(world.stores, world.env, {
      kind: "v1",
      operationId: "listCards",
      params: {},
      teakUserId: TEAK_USER,
      url: `https://api.teak.test/v1/cards?${query}`,
    })
  );
  return {
    status: answer.status,
    body: JSON.parse(answer.body) as {
      code?: string;
      error?: string;
      items: { id: string }[];
      pageInfo: { hasMore: boolean; nextCursor: string | null };
    },
  };
});

const ids = (items: { id: string }[]) => items.map((item) => item.id);
const imageIds = images.map((entry) => entry._id).reverse();

const TOO_BROAD = {
  code: "INVALID_INPUT",
  error: "Search is too broad. Add a type or date filter.",
};

describe("a listing reads at most 100 rows a scan", () => {
  it.live(
    "a filter the index doesn't cover answers an empty page with a cursor",
    () =>
      Effect.gen(function* () {
        const first = yield* listCards("archived=include&type=image");
        expect(first.body.items).toEqual([]);
        expect(first.body.pageInfo.hasMore).toBe(true);
        const cursor = encodeURIComponent(first.body.pageInfo.nextCursor ?? "");
        const next = yield* listCards(
          `archived=include&type=image&cursor=${cursor}`
        );
        expect(ids(next.body.items)).toEqual(imageIds);
        // That scan read 100 rows too, so older notes may still hold images.
        expect(next.body.pageInfo.hasMore).toBe(true);
      })
  );

  it.live("a type the index covers reads only that type's rows", () =>
    Effect.gen(function* () {
      const { body } = yield* listCards("type=image");
      expect(ids(body.items)).toEqual(imageIds);
      expect(body.pageInfo.hasMore).toBe(false);
    })
  );
});

describe("searches past the read budgets are too broad", () => {
  it.live(
    "a keyword read that fills 1,024 results without enough matches",
    () =>
      Effect.gen(function* () {
        expect(
          yield* listCards(`q=tomato&mode=keyword&createdAfter=${LATE}`)
        ).toEqual({ status: 400, body: TOO_BROAD as never });
      })
  );

  it.live("a tag read past 4,096 rows", () =>
    Effect.gen(function* () {
      expect(yield* listCards("tag=bulk")).toEqual({
        status: 400,
        body: TOO_BROAD as never,
      });
    })
  );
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

  it.live("refuses a walk cursor the backend didn't write", () =>
    Effect.gen(function* () {
      for (const position of [
        { segment: 1, page: null },
        { segment: 0, page: "a-foreign-page-cursor" },
      ]) {
        expect(
          yield* listCards(
            `sort=shuffle&shuffleSeed=5&cursor=${shuffleCursor(position)}`
          )
        ).toEqual(invalid as never);
      }
    })
  );

  it.live("continues from its own cursor through every card once", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      let cursor = "";
      for (let read = 0; read < 200; read += 1) {
        const { status, body } = yield* listCards(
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
    })
  );
});

describe("a listing's words read file text", () => {
  // Each scan window has its own 2 MiB budget for the text a query's words
  // read.
  it.live("with a fresh budget for each scan window", () =>
    Effect.gen(function* () {
      const own = yield* scenario();
      const big = (content: string) =>
        card({ type: "text", content, aiTranscriptCharCount: 1_200_000 });
      const filler = () => card({ type: "text", content: "filler" });
      saved = 5_000_000;
      const older = [filler(), filler(), filler(), filler(), filler()];
      const second = big("second transcript");
      const middle = Array.from({ length: 99 }, filler);
      const first = big("first transcript");
      yield* own.put("cards", [...older, second, ...middle, first]);
      yield* own.put(
        "cardSearchDocuments",
        [first, second].map((entry) => ({
          ...searchDocument(entry),
          searchableText: `${entry.content} about tomato`,
        }))
      );
      const answer = yield* Effect.promise(() =>
        serveRead(own.stores, own.env, {
          kind: "v1",
          operationId: "listCards",
          params: {},
          teakUserId: TEAK_USER,
          url: "https://api.teak.test/v1/cards?q=-tomato&limit=100",
        })
      );
      const found = ids(JSON.parse(answer.body).items);
      expect(found).toHaveLength(100);
      expect(found).not.toContain(first._id);
      expect(found).not.toContain(second._id);
    })
  );
});
