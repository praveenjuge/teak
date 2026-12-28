import { beforeAll, describe, expect, it } from "@teak/effect-test";
import { CARD_EMBEDDING_VERSION } from "@teak/shared/files/embeddings";
import { sha256Hex } from "@teak/shared/files/hash";
import { relevanceSearchKey } from "@teak/shared/search/relevance";
import { Effect } from "effect";
import { appReadAnswer } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { callV1 } from "../test/readCalls";
import { doc, type Scenario, scenario, TEAK_USER } from "../test/vaultScenario";
import { ftsQuery } from "./fts";
import { SEARCH_READS } from "./reads";

// Search and the card reads around it, on a seeded vault: which cards a
// keyword search finds (any term, the last as a prefix, file text too),
// what views and filters leave out, that pages continue where they stopped,
// meaning matches from the cached ranking, and what a signed-out call gets.

let world: Scenario;
let saved = 10_000;

const card = (fields: Record<string, unknown>) => {
  saved += 1000;
  return doc("cards", {
    type: "text",
    createdAt: saved,
    savedAt: saved,
    updatedAt: saved,
    ...fields,
  });
};

const searchDocument = (
  of: ReturnType<typeof card>,
  extra: Record<string, unknown> = {}
) => {
  const source = of as Record<string, unknown>;
  return doc("cardSearchDocuments", {
    cardId: of._id,
    searchableText: [
      source.content,
      ...((source.tags as string[] | undefined) ?? []),
    ]
      .filter(Boolean)
      .join("\n"),
    type: source.type,
    isDeleted: source.isDeleted,
    isArchived: source.isArchived,
    isFavorited: source.isFavorited,
    isHidden: source.isHidden,
    urlHost: source.urlHost,
    sourceUpdatedAt: source.updatedAt,
    cardCreatedAt: source.createdAt,
    cardSavedAt: source.savedAt,
    cardCreationTime: of._creationTime,
    ...extra,
  });
};

const soup = card({ content: "Tomato soup with basil", tags: ["recipes"] });
const bread = card({
  content: "Sourdough bread notes",
  tags: ["recipes"],
  isFavorited: true,
});
const tomatoes = card({ content: "Growing tomatoes on a balcony" });
const secret = card({
  content: "Tomato secret recipe",
  tags: ["secret"],
  isHidden: true,
});
const trashed = card({
  content: "Old tomato list",
  isDeleted: true,
  deletedAt: 1,
});
const archived = card({ content: "Archived tomato plan", isArchived: true });
const pdf = card({
  type: "document",
  content: "",
  fileKey: "users/x/file.pdf",
  fileMetadata: { fileName: "Guide.pdf", fileSize: 10, mimeType: "pdf" },
  hasExtractedText: true,
});
const linkCard = card({
  type: "link",
  content: "https://example.com/a",
  url: "https://example.com/a",
  urlHost: "example.com",
  urlKey: "example.com/a",
});
const linker = card({
  content: `See [[Broth|teak:${soup._id}]] and [[Gone|teak:missing]]`,
});
const meaningOnly = card({ content: "Gazpacho, served chilled" });
// Split at its vowel signs, "दुनिया" would be "द", "न" and the prefix "य",
// which "यह" (this) starts with.
const hindi = card({ content: "नमस्ते दुनिया" });
const hindiDecoy = card({ content: "यह किताब" });
const sketchInside = card({ content: "A quick sketch" });
const sketchPrefix = card({ content: "Sketchbook ideas" });
const sketchWord = card({ content: "Sketch of the porch" });
const sketchExact = card({ content: "Sketch" });
// 34 bytes: the index and the query both drop it.
const longWord = card({ content: "Supercalifragilisticexpialidocious tune" });
const all = [
  soup,
  bread,
  tomatoes,
  secret,
  trashed,
  archived,
  pdf,
  linkCard,
  linker,
  meaningOnly,
  hindi,
  hindiDecoy,
  sketchInside,
  sketchPrefix,
  sketchWord,
  sketchExact,
  longWord,
];

beforeAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("cards", all);
      yield* world.put(
        "cardSearchDocuments",
        all
          .filter((entry) => entry !== pdf)
          .map((entry) => searchDocument(entry))
      );
      yield* world.put("cardSearchDocuments", [searchDocument(pdf)]);
      yield* world.put("cardTextContents", [
        doc("cardTextContents", {
          cardId: pdf._id,
          kind: "document",
          text: "A field guide to heirloom tomatoes",
          charCount: 34,
          truncated: false,
        }),
      ]);
      yield* world.put("cardSearchTags", [
        ...[soup, bread].map((entry) =>
          doc("cardSearchTags", {
            cardId: entry._id,
            tag: "recipes",
            type: "text",
            isFavorited: (entry as { isFavorited?: boolean }).isFavorited,
            cardCreatedAt: entry.createdAt,
            cardSavedAt: entry.savedAt,
            sourceUpdatedAt: entry.updatedAt,
          })
        ),
      ]);
      yield* world.put("cardLinks", [
        doc("cardLinks", {
          fromCardId: linker._id,
          toCardId: soup._id,
          createdAt: 1,
        }),
      ]);
      yield* world.put("semanticSearchResults", [
        doc("semanticSearchResults", {
          key: yield* Effect.promise(() =>
            sha256Hex(`${CARD_EMBEDDING_VERSION}\ncold soup`)
          ),
          ranking: [
            { cardId: meaningOnly._id, score: 0.8 },
            { cardId: soup._id, score: 0.7 },
            { cardId: trashed._id, score: 0.9 },
          ],
          createdAt: 1,
          expiresAt: 2,
        }),
        doc("semanticSearchResults", {
          key: yield* Effect.promise(() =>
            sha256Hex(`${CARD_EMBEDDING_VERSION}\nzxqvbnm`)
          ),
          ranking: [
            { cardId: linkCard._id, score: 0.68 },
            { cardId: meaningOnly._id, score: 0.67 },
            { cardId: tomatoes._id, score: 0.66 },
            { cardId: soup._id, score: 0.61 },
          ],
          createdAt: 1,
          expiresAt: 2,
        }),
        doc("semanticSearchResults", {
          key: yield* Effect.promise(() =>
            sha256Hex(`${CARD_EMBEDDING_VERSION}\nfrosty`)
          ),
          ranking: [
            { cardId: meaningOnly._id, score: 0.71 },
            { cardId: tomatoes._id, score: 0.67 },
          ],
          createdAt: 1,
          expiresAt: 2,
        }),
        doc("semanticSearchResults", {
          key: yield* Effect.promise(() =>
            sha256Hex(`${CARD_EMBEDDING_VERSION}\nlike\n${soup._id}`)
          ),
          ranking: [
            { cardId: soup._id, score: 0.99 },
            { cardId: trashed._id, score: 0.9 },
            { cardId: archived._id, score: 0.86 },
            { cardId: meaningOnly._id, score: 0.74 },
            { cardId: tomatoes._id, score: 0.82 },
            { cardId: bread._id, score: 0.64 },
          ],
          createdAt: 1,
          expiresAt: 2,
        }),
        doc("semanticSearchResults", {
          key: yield* Effect.promise(() =>
            sha256Hex(`${CARD_EMBEDDING_VERSION}\nwarm soup`)
          ),
          status: "pending",
          ranking: [{ cardId: meaningOnly._id, score: 0.6 }],
          createdAt: 1,
          expiresAt: 2,
        }),
      ]);
      yield* world.put("searchRelevanceResults", [
        doc("searchRelevanceResults", {
          key: yield* Effect.promise(() => relevanceSearchKey("tomato soup")),
          scores: [
            { cardId: soup._id, score: 0.8, cardUpdatedAt: soup.updatedAt },
          ],
          createdAt: 1,
          expiresAt: 2,
        }),
      ]);
      yield* world.put("cardEmbeddings", [
        doc("cardEmbeddings", { cardId: soup._id }),
        doc("cardEmbeddings", {
          cardId: pdf._id,
          hash: "a".repeat(64),
        }),
      ]);
    })
  )
);

const context = (teakUserId: string | null = TEAK_USER): ReadContext => ({
  ...world.stores,
  env: world.env,
  now: Date.now(),
  requestUrl: "https://api.example.test/app",
  session: null,
  teakUserId,
});

const call = Effect.fnUntraced(function* <T>(
  name: keyof typeof SEARCH_READS,
  args: unknown,
  teakUserId: string | null = TEAK_USER
) {
  const read = SEARCH_READS[name];
  if (!read) {
    throw new Error(`no read ${name}`);
  }
  const answer = yield* appReadAnswer(
    read,
    context(teakUserId),
    JSON.stringify(args)
  );
  return { status: answer.status, body: JSON.parse(answer.body) as T };
});

interface Page {
  continueCursor: string | null;
  isDone: boolean;
  page: { _id: string; matchedByMeaning?: boolean }[];
}

const search = Effect.fnUntraced(function* (
  args: Record<string, unknown>,
  numItems = 20
) {
  return (yield* call<Page>("cards:searchCardsPaginated", {
    ...args,
    paginationOpts: { numItems, cursor: null },
  })).body;
});

const ids = (page: { page: { _id: string }[] }) =>
  page.page.map((entry) => entry._id).sort();

const sorted = (...entries: { _id: string }[]) =>
  entries.map((entry) => entry._id).sort();

describe("keyword search", () => {
  it.live("finds any term, the last one as a prefix, and file text", () =>
    Effect.gen(function* () {
      expect(ids(yield* search({ searchQuery: "tomat" }))).toEqual(
        sorted(soup, tomatoes, pdf)
      );
      expect(ids(yield* search({ searchQuery: "sourdough balcony" }))).toEqual(
        sorted(bread, tomatoes)
      );
      expect(ids(yield* search({ searchQuery: "tomat bread" }))).toEqual(
        sorted(bread)
      );
    })
  );

  it.live("keeps a word's combining marks", () =>
    Effect.gen(function* () {
      expect(ids(yield* search({ searchQuery: "दुनिया" }))).toEqual(
        sorted(hindi)
      );
      expect(ftsQuery("text", "สวัสดี ครับ")).toBe('{text} : ("สวัสดี" OR "ครับ"*)');
      // A virama isn't Alphabetic, so the word splits there.
      expect(ftsQuery("text", "नमस्ते")).toBe('{text} : ("नमस" OR "ते"*)');
    })
  );

  it.live("drops a term of 32 bytes or more", () =>
    Effect.gen(function* () {
      expect(
        ids(
          yield* search({ searchQuery: "supercalifragilisticexpialidocious" })
        )
      ).toEqual([]);
      expect(
        ids(
          yield* search({
            searchQuery: "supercalifragilisticexpialidocious tun",
          })
        )
      ).toEqual(sorted(longWord));
      // 31 bytes stays; 11 Devanagari code points are 33 bytes and go, and the
      // last term kept is the prefix.
      expect(ftsQuery("text", `${"a".repeat(31)} दुनियादुनियादु`)).toBe(
        `{text} : ("${"a".repeat(31)}"*)`
      );
    })
  );
});

describe("meaning matches", () => {
  it.live("adds cards the cached ranking names, flagged, within the view", () =>
    Effect.gen(function* () {
      const page = yield* search({ searchQuery: "cold soup" });
      expect(ids(page)).toEqual(sorted(soup, meaningOnly));
      const byMeaning = page.page.find(
        (entry) => entry._id === meaningOnly._id
      );
      expect(byMeaning?.matchedByMeaning).toBe(true);
      expect(
        ids(yield* search({ searchQuery: "cold soup", mode: "keyword" }))
      ).toEqual(sorted(soup));
    })
  );

  it.live("`GET /v1/cards` marks them the same way", () =>
    Effect.gen(function* () {
      const { body } = yield* callV1(
        world,
        "listCards",
        {},
        "https://api.teakvault.com/v1/cards?q=cold%20soup",
        {
          env: {
            CORE: {
              vectorQuery: () =>
                Promise.resolve({
                  matches: [
                    { id: meaningOnly._id, score: 0.8 },
                    { id: soup._id, score: 0.7 },
                  ],
                }),
            } as never,
            FILES_BASE: "https://files.test",
            FILES_SIGNING_SECRET: "secret",
          },
        }
      );
      expect(
        (body.items as { id: string; matchedByMeaning?: boolean }[])
          .map(({ id, matchedByMeaning }) => [id, matchedByMeaning])
          .sort()
      ).toEqual(
        [
          [soup._id, undefined],
          [meaningOnly._id, true],
        ].sort()
      );
    })
  );

  it.live("nonsense that only scores like every other card finds nothing", () =>
    Effect.gen(function* () {
      expect((yield* search({ searchQuery: "zxqvbnm" })).page).toEqual([]);
    })
  );

  it.live("words that match nothing show only the cards close in meaning", () =>
    Effect.gen(function* () {
      const page = yield* search({ searchQuery: "frosty" });
      expect(ids(page)).toEqual(sorted(meaningOnly));
      expect(page.page[0]?.matchedByMeaning).toBe(true);
    })
  );
});

describe("similar cards", () => {
  it.live(
    "a like: search leaves out its card, the view and distant cards",
    () =>
      Effect.gen(function* () {
        const page = yield* search({ searchQuery: `like:${soup._id}` });
        expect(ids(page)).toEqual(sorted(tomatoes, meaningOnly));
        expect(page.page.some((entry) => entry.matchedByMeaning)).toBe(false);
      })
  );

  it.live("Best match lists the closest first; newest reorders them", () =>
    Effect.gen(function* () {
      const order = Effect.fnUntraced(function* (sort: string) {
        return (yield* search({
          searchQuery: `like:${soup._id}`,
          sort,
        })).page.map((entry) => entry._id);
      });
      expect(yield* order("relevance")).toEqual([
        tomatoes._id,
        meaningOnly._id,
      ]);
      expect(yield* order("newest")).toEqual([meaningOnly._id, tomatoes._id]);
    })
  );

  it.live("words beside like: must all be in a card", () =>
    Effect.gen(function* () {
      expect(
        ids(yield* search({ searchQuery: `like:${soup._id} growing balcony` }))
      ).toEqual(sorted(tomatoes));
      expect(
        ids(yield* search({ searchQuery: `like:${soup._id} balcony gazpacho` }))
      ).toEqual([]);
    })
  );
});

describe("pages", () => {
  it.live("continue where the last one stopped, newest first", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const { body } = yield* call<Page>("cards:searchCardsPaginated", {
          paginationOpts: { numItems: 2, cursor },
        });
        seen.push(...body.page.map((entry) => entry._id));
        cursor = body.isDone ? null : body.continueCursor;
        pages += 1;
      } while (cursor && pages < 20);
      const library = all.filter(
        (entry) => ![secret, trashed, archived].includes(entry as typeof secret)
      );
      expect(seen).toEqual([...library].reverse().map((entry) => entry._id));
    })
  );

  it.live("of a ranked search page by offset and end with a null cursor", () =>
    Effect.gen(function* () {
      const first = yield* search({ searchQuery: "tomato" }, 2);
      expect(first.isDone).toBe(false);
      const { body: second } = yield* call<Page>("cards:searchCardsPaginated", {
        searchQuery: "tomato",
        paginationOpts: { numItems: 2, cursor: first.continueCursor },
      });
      expect(second.isDone).toBe(true);
      expect(second.continueCursor).toBeNull();
      expect(
        [...first.page, ...second.page].map((entry) => entry._id).sort()
      ).toEqual(sorted(soup, tomatoes, pdf));
    })
  );
});

describe("card links", () => {
  it.live(
    "suggestions rank an exact title, a whole-word start, then a prefix",
    () =>
      Effect.gen(function* () {
        const { body } = yield* call<{ title: string }[]>(
          "cards:searchCardLinkSuggestions",
          { query: "sketch" }
        );
        expect(body.map((entry) => entry.title)).toEqual([
          "Sketch",
          "Sketch of the porch",
          "Sketchbook ideas",
          "A quick sketch",
        ]);
      })
  );
});

describe("the reads around search", () => {
  it.live("answer a signed-out caller", () =>
    Effect.gen(function* () {
      expect(
        (yield* call(
          "cards:searchCardsPaginated",
          {
            paginationOpts: { numItems: 5, cursor: null },
          },
          null
        )).body
      ).toEqual({ page: [], isDone: true, continueCursor: null });
      expect((yield* call("cards:searchCards", {}, null)).body).toEqual([]);
      expect(
        (yield* call("cards:similarAnchorSummary", { cardId: soup._id }, null))
          .body
      ).toEqual({ status: "unavailable" });
      const download = yield* call<{ code: string }>(
        "cards:getFileDownloadUrl",
        { cardId: pdf._id },
        null
      );
      expect(download.status).toBe(401);
      expect(download.body.code).toBe("UNAUTHENTICATED");
    })
  );
});
