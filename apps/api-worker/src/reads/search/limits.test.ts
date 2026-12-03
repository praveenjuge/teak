import { beforeAll, describe, expect, test } from "bun:test";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
} from "../../test/vaultScenario";
import { runAppRead } from "../appApi";
import type { ReadContext } from "../context";
import { SEARCH_READS } from "./reads";

// What only large accounts reach, as Convex answers it: a search whose
// 1,024 index results leave too few cards past its filters ("too broad"),
// the paginated search's retry without filters, Trash counts cut at 8 MiB,
// and shuffle cursors that belong to one seed.

let world: Scenario;

const MATCHES = 1100;
const IN_RANGE = 10;
const FIRST_SAVED = 1_000_000;

const appleCards = Array.from({ length: MATCHES }, (_, index) =>
  doc("cards", {
    userId: TEAK_USER,
    type: "text",
    content: `apple fruit ${index}`,
    createdAt: FIRST_SAVED + index,
    savedAt: FIRST_SAVED + index,
    updatedAt: FIRST_SAVED + index,
  })
);
// The newest few, which rank first among equal matches, as on Convex.
const recent = appleCards.slice(-IN_RANGE);
const recentRange = {
  start: FIRST_SAVED + MATCHES - IN_RANGE,
  end: FIRST_SAVED + MATCHES,
};

// Found only by its file's text, and saved within the range.
const fileCard = doc("cards", {
  userId: TEAK_USER,
  type: "document",
  content: "",
  createdAt: recentRange.start,
  savedAt: recentRange.start,
  updatedAt: recentRange.start,
});

const NOTE_CHARS = 600_000;
const TRASHED = 20;
const trashedNotes = Array.from({ length: TRASHED }, (_, index) =>
  doc("cards", {
    userId: TEAK_USER,
    type: "text",
    content: "x".repeat(NOTE_CHARS),
    isDeleted: true,
    deletedAt: 1,
    createdAt: index,
    savedAt: index,
    updatedAt: index,
  })
);

const searchDocument = (card: (typeof appleCards)[number], text: string) =>
  doc("cardSearchDocuments", {
    cardId: card._id,
    userId: TEAK_USER,
    searchableText: text,
    type: card.type,
    sourceUpdatedAt: card.updatedAt,
    cardCreatedAt: card.createdAt,
    cardSavedAt: card.savedAt,
    cardCreationTime: card._creationTime,
  });

beforeAll(async () => {
  world = await scenario();
  await world.put("cards", [...appleCards, fileCard, ...trashedNotes]);
  await world.put("cardSearchDocuments", [
    ...appleCards.map((card) => searchDocument(card, card.content as string)),
    searchDocument(fileCard, "Guide.pdf"),
  ]);
  await world.put("cardTextContents", [
    doc("cardTextContents", {
      cardId: fileCard._id,
      userId: TEAK_USER,
      kind: "document",
      text: "An apple orchard guide",
      charCount: 22,
      truncated: false,
    }),
  ]);
});

const context = (): ReadContext => ({
  ...world.stores,
  env: world.env,
  now: Date.now(),
  requestUrl: "https://api.example.test/app",
  session: null,
  teakUserId: TEAK_USER,
});

const call = async <T>(name: keyof typeof SEARCH_READS, args: unknown) => {
  const read = SEARCH_READS[name];
  if (!read) {
    throw new Error(`no read ${name}`);
  }
  const answer = await runAppRead(read, context(), JSON.stringify(args));
  return { status: answer.status, body: JSON.parse(answer.body) as T };
};

interface Page {
  continueCursor: string | null;
  isDone: boolean;
  page: { _id: string }[];
}

const TOO_BROAD = {
  code: "INVALID_INPUT",
  error: "Search is too broad. Add a type or date filter.",
  data: {
    code: "INVALID_INPUT",
    message: "Search is too broad. Add a type or date filter.",
    reason: "search_too_broad",
  },
};

describe("a search past the index's 1,024 results", () => {
  test("searchCards fails too broad when its filters leave too few", async () => {
    const answer = await call("cards:searchCards", {
      searchQuery: "apple",
      createdAtRange: recentRange,
    });
    expect(answer).toEqual({ status: 400, body: TOO_BROAD });
  });

  test("searchCards answers when enough pass", async () => {
    const answer = await call<{ _id: string }[]>("cards:searchCards", {
      searchQuery: "apple",
      limit: 20,
    });
    expect(answer.status).toBe(200);
    expect(answer.body).toHaveLength(20);
  });

  test("the paginated search retries without filters, and adds no file text", async () => {
    const answer = await call<Page>("cards:searchCardsPaginated", {
      searchQuery: "apple",
      createdAtRange: recentRange,
      paginationOpts: { numItems: 50, cursor: null },
    });
    expect(answer.status).toBe(200);
    // The file card is in range and holds "apple", but the retry filled
    // every slot from the index, so its text is never read.
    expect(answer.body.page.map((card) => card._id).sort()).toEqual(
      recent.map((card) => card._id).sort()
    );
  });

  test("a search that fits finds file text", async () => {
    const answer = await call<Page>("cards:searchCardsPaginated", {
      searchQuery: "orchard",
      paginationOpts: { numItems: 50, cursor: null },
    });
    expect(answer.body.page.map((card) => card._id)).toEqual([fileCard._id]);
  });
});

describe("trashCount", () => {
  test("stops once it has read 8 MiB of trashed cards", async () => {
    const { body } = await call<{ count: number; more: boolean }>(
      "cards:trashCount",
      {}
    );
    // About 600 KB each: the 14th card passes 8 MiB.
    expect(body).toEqual({ count: 14, more: true });
  });
});

describe("shuffle cursors", () => {
  const shuffled = (shuffleSeed: number, cursor: string | null) =>
    call<Page>("cards:searchCardsPaginated", {
      sort: "shuffle",
      shuffleSeed,
      paginationOpts: { numItems: 3, cursor },
    });

  test("continue the walk of their own seed and start another seed over", async () => {
    const first = (await shuffled(7, null)).body;
    const next = (await shuffled(7, first.continueCursor)).body;
    const opening = [...first.page, ...next.page].map((card) => card._id);
    expect(opening).toHaveLength(6);
    expect(new Set(opening).size).toBe(6);
    const otherSeed = (await shuffled(8, first.continueCursor)).body;
    const otherStart = (await shuffled(8, null)).body;
    expect(otherSeed.page.map((card) => card._id)).toEqual(
      otherStart.page.map((card) => card._id)
    );
  });

  test("walk every card once", async () => {
    const walk = async (args: Record<string, unknown>) => {
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let pages = 0; pages < 50; pages += 1) {
        const { body }: { body: Page } = await call<Page>(
          "cards:searchCardsPaginated",
          { ...args, paginationOpts: { numItems: 100, cursor } }
        );
        seen.push(...body.page.map((card) => card._id));
        if (body.isDone) {
          return seen;
        }
        cursor = body.continueCursor;
      }
      throw new Error("the walk didn't finish");
    };
    const shuffledIds = await walk({ sort: "shuffle", shuffleSeed: 7 });
    const listedIds = await walk({});
    expect(new Set(shuffledIds).size).toBe(shuffledIds.length);
    expect([...shuffledIds].sort()).toEqual([...listedIds].sort());
  });
});
