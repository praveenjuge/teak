import {
  beforeAll,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { doc, type Scenario, scenario, TEAK_USER } from "../test/vaultScenario";
import { asUser } from "../test/writeCalls";
import { type SearchCardsPaginatedArgs, searchPaginated } from "./paginated";

// What only large accounts reach: a search whose 1,024 index results leave
// too few cards past its filters, and Trash counts cut at 8 MiB.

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
    cardId: card.id,
    searchableText: text,
    type: card.type,
    sourceUpdatedAt: card.updatedAt,
    cardCreatedAt: card.createdAt,
    cardSavedAt: card.savedAt,
    cardCreationTime: card.creationTime,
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
          cardId: fileCard.id,
          kind: "document",
          text: "An apple orchard guide",
          charCount: 22,
          truncated: false,
        }),
      ]);
    })
  )
);

const search = (args: Omit<SearchCardsPaginatedArgs, "paginationOpts">) =>
  searchPaginated(
    {
      ...world.stores,
      env: world.env,
      now: Date.now(),
      requestUrl: "https://api.example.test/v1",
      session: null,
      teakUserId: TEAK_USER,
    },
    { ...args, paginationOpts: { numItems: 50, cursor: null } }
  );

describe("a search past the index's 1,024 results", () => {
  it.live("it retries without filters, and adds no file text", () =>
    Effect.gen(function* () {
      const answer = yield* search({
        searchQuery: "apple",
        createdAtRange: recentRange,
      });
      // The file card is in range and holds "apple", but the retry filled
      // every slot from the index, so its text is never read.
      expect(answer.page.map((card) => card.id).sort()).toEqual(
        recent.map((card) => card.id).sort()
      );
    })
  );

  it.live("a search that fits finds file text", () =>
    Effect.gen(function* () {
      const answer = yield* search({
        searchQuery: "orchard",
      });
      expect(answer.page.map((card) => card.id)).toEqual([fileCard.id]);
    })
  );
});

describe("trashCount", () => {
  it.live("stops once it has read 8 MiB of trashed cards", () =>
    Effect.gen(function* () {
      const { body } = yield* asUser(world, "getTrashCount");
      // About 600 KB each: the 14th card passes 8 MiB.
      expect(body).toEqual({ count: 14, more: true });
    })
  );
});
