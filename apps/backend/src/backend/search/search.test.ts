import { CARD_EMBEDDING_VERSION } from "@teak/shared/files/embeddings";
import { sha256Hex } from "@teak/shared/files/hash";
import { relevanceSearchKey } from "@teak/shared/search/relevance";
import {
  beforeAll,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { ReadContext } from "../reads/context";
import { callV1 } from "../test/readCalls";
import { doc, type Scenario, scenario, TEAK_USER } from "../test/vaultScenario";
import { asUser } from "../test/writeCalls";
import { ftsQuery, searchDocuments } from "./fts";
import { type SearchCardsPaginatedArgs, searchPaginated } from "./paginated";

// Search and the card reads around it, on a seeded vault: which cards a
// keyword search finds (any term, the last as a prefix, file text too),
// what views and filters leave out, that pages continue where they stopped,
// and meaning matches from the cached ranking.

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
    cardId: of.id,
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
    cardCreationTime: of.creationTime,
    ...extra,
  });
};

const soup = card({ content: "Tomato soup with basil", tags: ["recipes"] });
const bread = card({
  content: "Sourdough bread notes",
  tags: ["recipes"],
  isFavorited: true,
});
const tomatoes = card({ content: "Growing tomatoes on a balcôny\\_1" });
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
  content: `See [[Broth|teak:${soup.id}]] and [[Gone|teak:missing]]`,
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
// None of these scripts puts spaces between words, so the index keeps each
// run as one word.
const japanese = card({ content: "週末に行く東京タワーのメモ" });
const chinese = card({ content: "明天去超市买牛奶" });
const thai = card({ content: "สูตรแกงเขียวหวาน" });
const thaiWater = card({ content: "ดื่มน้ำเยอะๆ" });
const cafe = card({ content: "東京CAFÉ" });
const korean = card({ content: "주간회의를 정리한 노트" });
const momsPie = card({ content: "Mom\u2019s rhubarb pie" });
const spareKeys = card({ content: "Spare keys, somewhere safe" });
const itsRaining = card({ content: "It\u2019s raining" });
const itShould = card({ content: "It should clear up" });
const obrien = card({ content: "Call O\u2019Brien back" });
const istanbul = card({ content: "İstanbul travel guide" });
const cremeBrulee = card({ content: "Crème brûlée torch" });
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
  japanese,
  chinese,
  thai,
  thaiWater,
  cafe,
  korean,
  momsPie,
  spareKeys,
  itsRaining,
  itShould,
  obrien,
  istanbul,
  cremeBrulee,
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
          cardId: pdf.id,
          kind: "document",
          text: "A field guide to heirloom tomatoes, or 家庭菜園の手引き",
          charCount: 47,
          truncated: false,
        }),
      ]);
      yield* world.put("cardSearchTags", [
        ...[soup, bread].map((entry) =>
          doc("cardSearchTags", {
            cardId: entry.id,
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
          fromCardId: linker.id,
          toCardId: soup.id,
          createdAt: 1,
        }),
      ]);
      yield* world.put("semanticSearchResults", [
        doc("semanticSearchResults", {
          key: yield* Effect.promise(() =>
            sha256Hex(`${CARD_EMBEDDING_VERSION}\ncold soup`)
          ),
          ranking: [
            { cardId: meaningOnly.id, score: 0.8 },
            { cardId: soup.id, score: 0.7 },
            { cardId: trashed.id, score: 0.9 },
          ],
          createdAt: 1,
          expiresAt: 2,
        }),
        doc("semanticSearchResults", {
          key: yield* Effect.promise(() =>
            sha256Hex(`${CARD_EMBEDDING_VERSION}\nzxqvbnm`)
          ),
          ranking: [
            { cardId: linkCard.id, score: 0.68 },
            { cardId: meaningOnly.id, score: 0.67 },
            { cardId: tomatoes.id, score: 0.66 },
            { cardId: soup.id, score: 0.61 },
          ],
          createdAt: 1,
          expiresAt: 2,
        }),
        doc("semanticSearchResults", {
          key: yield* Effect.promise(() =>
            sha256Hex(`${CARD_EMBEDDING_VERSION}\nfrosty`)
          ),
          ranking: [
            { cardId: meaningOnly.id, score: 0.71 },
            { cardId: tomatoes.id, score: 0.67 },
          ],
          createdAt: 1,
          expiresAt: 2,
        }),
        doc("semanticSearchResults", {
          key: yield* Effect.promise(() =>
            sha256Hex(`${CARD_EMBEDDING_VERSION}\nlike\n${soup.id}`)
          ),
          ranking: [
            { cardId: soup.id, score: 0.99 },
            { cardId: trashed.id, score: 0.9 },
            { cardId: archived.id, score: 0.86 },
            { cardId: meaningOnly.id, score: 0.74 },
            { cardId: tomatoes.id, score: 0.82 },
            { cardId: bread.id, score: 0.64 },
          ],
          createdAt: 1,
          expiresAt: 2,
        }),
        doc("semanticSearchResults", {
          key: yield* Effect.promise(() =>
            sha256Hex(`${CARD_EMBEDDING_VERSION}\nwarm soup`)
          ),
          status: "pending",
          ranking: [{ cardId: meaningOnly.id, score: 0.6 }],
          createdAt: 1,
          expiresAt: 2,
        }),
      ]);
      yield* world.put("searchRelevanceResults", [
        doc("searchRelevanceResults", {
          key: yield* Effect.promise(() => relevanceSearchKey("tomato soup")),
          scores: [
            { cardId: soup.id, score: 0.8, cardUpdatedAt: soup.updatedAt },
          ],
          createdAt: 1,
          expiresAt: 2,
        }),
      ]);
      yield* world.put("cardEmbeddings", [
        doc("cardEmbeddings", { cardId: soup.id }),
        doc("cardEmbeddings", {
          cardId: pdf.id,
          hash: "a".repeat(64),
        }),
      ]);
    })
  )
);

const context = (): ReadContext => ({
  ...world.stores,
  env: world.env,
  now: Date.now(),
  requestUrl: "https://api.example.test/v1",
  session: null,
  teakUserId: TEAK_USER,
});

const search = (
  args: Omit<SearchCardsPaginatedArgs, "paginationOpts">,
  numItems = 20,
  cursor: string | null = null
) =>
  searchPaginated(context(), { ...args, paginationOpts: { numItems, cursor } });

type PageOf = Effect.Success<ReturnType<typeof search>>;

const ids = (page: { page: { id: string }[] }) =>
  page.page.map((entry) => entry.id).sort();

const sorted = (...entries: { id: string }[]) =>
  entries.map((entry) => entry.id).sort();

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
      // A virama isn't Alphabetic, so the word splits there.
      expect(ftsQuery("text", "नमस्ते")).toBe('{text} : ("नमस" OR "ते"*)');
    })
  );

  it.live("finds a word inside text written without spaces", () =>
    Effect.gen(function* () {
      const finds = Effect.fnUntraced(function* (
        searchQuery: string,
        ...expected: { id: string }[]
      ) {
        expect(ids(yield* search({ searchQuery }))).toEqual(
          sorted(...expected)
        );
      });
      yield* finds("メモ", japanese);
      yield* finds("東京タワー", japanese);
      yield* finds("牛奶", chinese);
      yield* finds("เขียวหวาน", thai);
      // Its tone mark isn't a letter; "น" and "ำ" apart are in every Thai note.
      yield* finds("น้ำ", thaiWater);
      yield* finds("회의", korean);
      yield* finds("'メモ'", japanese);
      yield* finds("\u2019牛奶\u2019", chinese);
      // SQLite's own lowercase only knows ASCII letters.
      yield* finds("東京café", cafe);
      // Longer than the index's 31 bytes.
      yield* finds("週末に行く東京タワーのメモ", japanese);
      // A file's text too.
      yield* finds("菜園", pdf);
      yield* finds("珈琲");
      // Any of the words, with the index's own beside them.
      yield* finds("メモ 牛奶", japanese, chinese);
      yield* finds("sourdou 牛奶", chinese);
      yield* finds("牛奶 sourdou", bread, chinese);
    })
  );

  it.live("ranks a card by how many of the words it holds", () =>
    Effect.gen(function* () {
      const found = yield* searchDocuments(
        context(),
        "searchableText",
        "牛奶 sourdough bread",
        { archived: "any", userId: TEAK_USER },
        10
      );
      // The Chinese note is newer but holds one of the three.
      expect(found.map((document) => document.cardId)).toEqual([
        bread.id,
        chinese.id,
      ]);
    })
  );

  it.live("keeps the filters on a search inside unspaced text", () =>
    Effect.gen(function* () {
      expect(
        ids(yield* search({ searchQuery: "メモ", favoritesOnly: true }))
      ).toEqual([]);
      expect(
        ids(yield* search({ searchQuery: "メモ", types: ["link"] }))
      ).toEqual([]);
    })
  );

  it.live("reads a word with an apostrophe as one word", () =>
    Effect.gen(function* () {
      // "s" by itself, as a prefix, would find "Spare", "soup" and more.
      expect(ids(yield* search({ searchQuery: "mom's" }))).toEqual(
        sorted(momsPie)
      );
      expect(ids(yield* search({ searchQuery: "Mom\u2019s" }))).toEqual(
        sorted(momsPie)
      );
      // The index holds "it's" as "it" and then "s".
      expect(ids(yield* search({ searchQuery: "it's" }))).toEqual(
        sorted(itsRaining)
      );
      expect(ids(yield* search({ searchQuery: "o'bri" }))).toEqual(
        sorted(obrien)
      );
      expect(ftsQuery("text", "mom's pie")).toBe(
        `{text} : ("mom's" OR "mom" OR "pie"*)`
      );
      expect(ftsQuery("text", "abc'".repeat(500))).toBe(
        `{text} : ("abc'abc'abc'abc"* OR "abc"* OR "abc"* OR "abc"* OR "abc"*)`
      );
      expect(ftsQuery("text", "it's")).toBe(`{text} : ("it's")`);
      expect(ftsQuery("text", "l'été")).toBe(`{text} : ("l'été"* OR "été"*)`);
      expect(ftsQuery("text", "'quoted'")).toBe('{text} : ("quoted"*)');
    })
  );

  it.live("keeps a capital dotted İ in its word", () =>
    Effect.gen(function* () {
      for (const searchQuery of ["İstanbul", "istanbul", "İstan"]) {
        expect(ids(yield* search({ searchQuery }))).toEqual(sorted(istanbul));
      }
    })
  );

  it.live("a plural finds the singular, whole and counted as held", () =>
    Effect.gen(function* () {
      const page = yield* search({ searchQuery: "sketches" });
      expect(ids(page)).toEqual(sorted(sketchInside, sketchWord, sketchExact));
      expect(page.wordsMatched).toBe(true);
    })
  );

  it.live("counts a word without its accents as held", () =>
    Effect.gen(function* () {
      const page = yield* search({ searchQuery: "creme brulee" });
      expect(ids(page)).toEqual(sorted(cremeBrulee));
      expect(page.wordsMatched).toBe(true);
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
      const byMeaning = page.page.find((entry) => entry.id === meaningOnly.id);
      expect(byMeaning?.matchedByMeaning).toBe(true);
      expect(
        ids(yield* search({ searchQuery: "cold soup", mode: "keyword" }))
      ).toEqual(sorted(soup));
    })
  );

  it.live("waits for an index that is slow to answer its first question", () =>
    Effect.gen(function* () {
      const matches = [{ id: meaningOnly.id, score: 0.8 }];
      const slowly = <T>(value: T) =>
        Effect.runPromise(Effect.as(Effect.sleep("1700 millis"), value));
      const ask = (query: string) =>
        callV1(
          world,
          "listCards",
          {},
          `https://api.teakvault.com/v1/cards?${query}`,
          {
            env: {
              CORE: {
                vectorQuery: () => slowly({ matches }),
                vectorSimilar: () => slowly({ found: true, matches }),
              } as never,
              FILES_BASE: "https://files.test",
              FILES_SIGNING_SECRET: "secret",
            },
          }
        );
      const [words, similar] = yield* Effect.all(
        [ask("q=cold%20soup"), ask(`similarTo=${soup.id}`)],
        { concurrency: 2 }
      );
      expect(words.body.searchMode).toBe("hybrid");
      expect(similar.status).toBe(200);
      expect(
        (similar.body.items as { id: string }[]).map(({ id }) => id)
      ).toEqual([meaningOnly.id]);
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
                    { id: meaningOnly.id, score: 0.8 },
                    { id: soup.id, score: 0.7 },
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
          [soup.id, undefined],
          [meaningOnly.id, true],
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
        const page = yield* search({ searchQuery: `like:${soup.id}` });
        expect(ids(page)).toEqual(sorted(tomatoes, meaningOnly));
        expect(page.page.some((entry) => entry.matchedByMeaning)).toBe(false);
      })
  );

  it.live("Best match lists the closest first; newest reorders them", () =>
    Effect.gen(function* () {
      const order = Effect.fnUntraced(function* (sort: "newest" | "relevance") {
        return (yield* search({
          searchQuery: `like:${soup.id}`,
          sort,
        })).page.map((entry) => entry.id);
      });
      expect(yield* order("relevance")).toEqual([tomatoes.id, meaningOnly.id]);
      expect(yield* order("newest")).toEqual([meaningOnly.id, tomatoes.id]);
    })
  );

  it.live("words beside like: must all be in a card", () =>
    Effect.gen(function* () {
      expect(
        ids(yield* search({ searchQuery: `like:${soup.id} growing balcony` }))
      ).toEqual(sorted(tomatoes));
      expect(
        ids(yield* search({ searchQuery: `like:${soup.id} balcony_1` }))
      ).toEqual(sorted(tomatoes));
      expect(
        ids(yield* search({ searchQuery: `like:${soup.id} balconies` }))
      ).toEqual(sorted(tomatoes));
      expect(
        ids(yield* search({ searchQuery: `like:${soup.id} balcony gazpacho` }))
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
        const body: PageOf = yield* search({}, 2, cursor);
        seen.push(...body.page.map((entry) => entry.id));
        cursor = body.isDone ? null : body.continueCursor;
        pages += 1;
      } while (cursor && pages < 20);
      const library = all.filter(
        (entry) => ![secret, trashed, archived].includes(entry as typeof secret)
      );
      expect(seen).toEqual([...library].reverse().map((entry) => entry.id));
    })
  );

  it.live("of a ranked search page by offset and end with a null cursor", () =>
    Effect.gen(function* () {
      const first = yield* search({ searchQuery: "tomato" }, 2);
      expect(first.isDone).toBe(false);
      const second = yield* search(
        { searchQuery: "tomato" },
        2,
        first.continueCursor
      );
      expect(second.isDone).toBe(true);
      expect(second.continueCursor).toBeNull();
      expect(
        [...first.page, ...second.page].map((entry) => entry.id).sort()
      ).toEqual(sorted(soup, tomatoes, pdf));
    })
  );
});

describe("card links", () => {
  it.live(
    "suggestions rank an exact title, a whole-word start, then a prefix",
    () =>
      Effect.gen(function* () {
        const { body } = yield* asUser(world, "listCardLinkSuggestions", {
          query: { q: "sketch" },
        });
        expect(
          body.items.map((entry: { title: string }) => entry.title)
        ).toEqual([
          "Sketch",
          "Sketch of the porch",
          "Sketchbook ideas",
          "A quick sketch",
        ]);
      })
  );
});
