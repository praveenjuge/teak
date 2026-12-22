import { beforeAll, describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { appReadAnswer } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { doc, type Scenario, scenario, TEAK_USER } from "../test/vaultScenario";
import { SEARCH_READS } from "./reads";

// What only large accounts reach: a search whose
// 1,024 index results leave too few cards past its filters ("too broad"),
// the paginated search's retry without filters, Trash counts cut at 8 MiB,
// and shuffle cursors that belong to one seed.

let world: Scenario;

const MATCHES = 1100;
const IN_RANGE = 10;
const FIRST_SAVED = 1_000_000;

const appleCards = Array.from({ length: MATCHES }, (_, index) =>
  doc("cards", {
    type: "text",
    content: `apple fruit ${index}`,
    createdAt: FIRST_SAVED + index,
    savedAt: FIRST_SAVED + index,
    updatedAt: FIRST_SAVED + index,
  })
);
const recent = appleCards.slice(-IN_RANGE);
const recentRange = {
  start: FIRST_SAVED + MATCHES - IN_RANGE,
  end: FIRST_SAVED + MATCHES,
};

const fileCard = doc("cards", {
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
    searchableText: text,
    type: card.type,
    sourceUpdatedAt: card.updatedAt,
    cardCreatedAt: card.createdAt,
    cardSavedAt: card.savedAt,
    cardCreationTime: card._creationTime,
  });

beforeAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("cards", [...appleCards, fileCard, ...trashedNotes]);
      yield* world.put("cardSearchDocuments", [
        ...appleCards.map((card) =>
          searchDocument(card, card.content as string)
        ),
        searchDocument(fileCard, "Guide.pdf"),
      ]);
      yield* world.put("cardTextContents", [
        doc("cardTextContents", {
          cardId: fileCard._id,
          kind: "document",
          text: "An apple orchard guide",
          charCount: 22,
          truncated: false,
        }),
      ]);
    })
  )
);

const context = (): ReadContext => ({
  ...world.stores,
  env: world.env,
  now: Date.now(),
  requestUrl: "https://api.example.test/app",
  session: null,
  teakUserId: TEAK_USER,
});

const call = Effect.fnUntraced(function* <T>(
  name: keyof typeof SEARCH_READS,
  args: unknown
) {
  const read = SEARCH_READS[name];
  if (!read) {
    throw new Error(`no read ${name}`);
  }
  const answer = yield* appReadAnswer(read, context(), JSON.stringify(args));
  return { status: answer.status, body: JSON.parse(answer.body) as T };
});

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
  it.live("searchCards fails too broad when its filters leave too few", () =>
    Effect.gen(function* () {
      const answer = yield* call("cards:searchCards", {
        searchQuery: "apple",
        createdAtRange: recentRange,
      });
      expect(answer).toEqual({ status: 400, body: TOO_BROAD });
    })
  );

  it.live(
    "the paginated search retries without filters, and adds no file text",
    () =>
      Effect.gen(function* () {
        const answer = yield* call<Page>("cards:searchCardsPaginated", {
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
      })
  );

  it.live("a search that fits finds file text", () =>
    Effect.gen(function* () {
      const answer = yield* call<Page>("cards:searchCardsPaginated", {
        searchQuery: "orchard",
        paginationOpts: { numItems: 50, cursor: null },
      });
      expect(answer.body.page.map((card) => card._id)).toEqual([fileCard._id]);
    })
  );
});

describe("trashCount", () => {
  it.live("stops once it has read 8 MiB of trashed cards", () =>
    Effect.gen(function* () {
      const { body } = yield* call<{ count: number; more: boolean }>(
        "cards:trashCount",
        {}
      );
      // About 600 KB each: the 14th card passes 8 MiB.
      expect(body).toEqual({ count: 14, more: true });
    })
  );
});
