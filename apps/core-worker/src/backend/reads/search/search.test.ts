import { beforeAll, describe, expect, test } from "bun:test";
import { CARD_EMBEDDING_VERSION } from "@teak/shared/files/embeddings";
import { sha256Hex } from "@teak/shared/files/hash";
import { relevanceSearchKey } from "@teak/shared/search/relevance";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
} from "../../test/vaultScenario";
import { runAppRead } from "../appApi";
import type { ReadContext } from "../context";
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
    userId: TEAK_USER,
    type: "text",
    createdAt: saved,
    savedAt: saved,
    updatedAt: saved,
    ...fields,
  });
};

/** A card's search document, as the search sync writes it. */
const searchDocument = (
  of: ReturnType<typeof card>,
  extra: Record<string, unknown> = {}
) => {
  const source = of as Record<string, unknown>;
  return doc("cardSearchDocuments", {
    cardId: of._id,
    userId: TEAK_USER,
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
// Link suggestions for "sketch": an exact title, a whole-word start, a plain
// prefix and a match inside, saved newest first in the reverse order.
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

beforeAll(async () => {
  world = await scenario();
  await world.put("cards", all);
  await world.put(
    "cardSearchDocuments",
    all.filter((entry) => entry !== pdf).map((entry) => searchDocument(entry))
  );
  await world.put("cardSearchDocuments", [searchDocument(pdf)]);
  await world.put("cardTextContents", [
    doc("cardTextContents", {
      cardId: pdf._id,
      userId: TEAK_USER,
      kind: "document",
      text: "A field guide to heirloom tomatoes",
      charCount: 34,
      truncated: false,
    }),
  ]);
  await world.put("cardSearchTags", [
    ...[soup, bread].map((entry) =>
      doc("cardSearchTags", {
        cardId: entry._id,
        userId: TEAK_USER,
        tag: "recipes",
        type: "text",
        isFavorited: (entry as { isFavorited?: boolean }).isFavorited,
        cardCreatedAt: entry.createdAt,
        cardSavedAt: entry.savedAt,
        sourceUpdatedAt: entry.updatedAt,
        syncGeneration: 1,
      })
    ),
  ]);
  await world.put("cardLinks", [
    doc("cardLinks", {
      userId: TEAK_USER,
      fromCardId: linker._id,
      toCardId: soup._id,
      createdAt: 1,
    }),
  ]);
  await world.put("semanticSearchResults", [
    doc("semanticSearchResults", {
      userId: TEAK_USER,
      key: await sha256Hex(`${CARD_EMBEDDING_VERSION}\ncold soup`),
      ranking: [
        { cardId: meaningOnly._id, score: 0.8 },
        { cardId: soup._id, score: 0.7 },
        { cardId: trashed._id, score: 0.9 },
      ],
      createdAt: 1,
      expiresAt: 2,
    }),
    // Nonsense: EmbeddingGemma 2 still scores cards 0.6 to 0.68.
    doc("semanticSearchResults", {
      userId: TEAK_USER,
      key: await sha256Hex(`${CARD_EMBEDDING_VERSION}\nzxqvbnm`),
      ranking: [
        { cardId: linkCard._id, score: 0.68 },
        { cardId: meaningOnly._id, score: 0.67 },
        { cardId: tomatoes._id, score: 0.66 },
        { cardId: soup._id, score: 0.61 },
      ],
      createdAt: 1,
      expiresAt: 2,
    }),
    // A word no card holds, near one card's meaning.
    doc("semanticSearchResults", {
      userId: TEAK_USER,
      key: await sha256Hex(`${CARD_EMBEDDING_VERSION}\nfrosty`),
      ranking: [
        { cardId: meaningOnly._id, score: 0.71 },
        { cardId: tomatoes._id, score: 0.67 },
      ],
      createdAt: 1,
      expiresAt: 2,
    }),
    // Cards like the soup: the soup itself ranks first, as a ranking can,
    // and is left out.
    doc("semanticSearchResults", {
      userId: TEAK_USER,
      key: await sha256Hex(`${CARD_EMBEDDING_VERSION}\nlike\n${soup._id}`),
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
    // A "like:" card with no vector yet: no ranking to use.
    doc("semanticSearchResults", {
      userId: TEAK_USER,
      key: await sha256Hex(`${CARD_EMBEDDING_VERSION}\nwarm soup`),
      status: "pending",
      ranking: [{ cardId: meaningOnly._id, score: 0.6 }],
      createdAt: 1,
      expiresAt: 2,
    }),
  ]);
  await world.put("searchRelevanceResults", [
    doc("searchRelevanceResults", {
      userId: TEAK_USER,
      key: await relevanceSearchKey("tomato soup"),
      scores: [{ cardId: soup._id, score: 0.8, cardUpdatedAt: soup.updatedAt }],
      createdAt: 1,
      expiresAt: 2,
    }),
  ]);
  await world.put("cardEmbeddings", [
    doc("cardEmbeddings", { cardId: soup._id, userId: TEAK_USER }),
    doc("cardEmbeddings", {
      cardId: pdf._id,
      userId: TEAK_USER,
      hash: "a".repeat(64),
    }),
  ]);
});

const context = (teakUserId: string | null = TEAK_USER): ReadContext => ({
  ...world.stores,
  env: world.env,
  now: Date.now(),
  requestUrl: "https://api.example.test/app",
  session: null,
  teakUserId,
});

const call = async <T>(
  name: keyof typeof SEARCH_READS,
  args: unknown,
  teakUserId: string | null = TEAK_USER
) => {
  const read = SEARCH_READS[name];
  if (!read) {
    throw new Error(`no read ${name}`);
  }
  const answer = await runAppRead(
    read,
    context(teakUserId),
    JSON.stringify(args)
  );
  return { status: answer.status, body: JSON.parse(answer.body) as T };
};

interface Page {
  continueCursor: string | null;
  isDone: boolean;
  page: { _id: string; matchedByMeaning?: boolean }[];
}

const search = async (args: Record<string, unknown>, numItems = 20) =>
  (
    await call<Page>("cards:searchCardsPaginated", {
      ...args,
      paginationOpts: { numItems, cursor: null },
    })
  ).body;

const ids = (page: { page: { _id: string }[] }) =>
  page.page.map((entry) => entry._id).sort();

const sorted = (...entries: { _id: string }[]) =>
  entries.map((entry) => entry._id).sort();

describe("keyword search", () => {
  test("finds any term, the last one as a prefix, and file text", async () => {
    expect(ids(await search({ searchQuery: "tomat" }))).toEqual(
      sorted(soup, tomatoes, pdf)
    );
    expect(ids(await search({ searchQuery: "sourdough balcony" }))).toEqual(
      sorted(bread, tomatoes)
    );
    // "tomat" is a prefix only as the last term.
    expect(ids(await search({ searchQuery: "tomat bread" }))).toEqual(
      sorted(bread)
    );
  });

  test("keeps a word's combining marks", async () => {
    expect(ids(await search({ searchQuery: "दुनिया" }))).toEqual(sorted(hindi));
    expect(ftsQuery("text", "สวัสดี ครับ")).toBe('{text} : ("สวัสดี" OR "ครับ"*)');
    // A virama isn't Alphabetic, so the word splits there.
    expect(ftsQuery("text", "नमस्ते")).toBe('{text} : ("नमस" OR "ते"*)');
  });

  test("drops a term of 32 bytes or more", async () => {
    expect(
      ids(await search({ searchQuery: "supercalifragilisticexpialidocious" }))
    ).toEqual([]);
    expect(
      ids(
        await search({ searchQuery: "supercalifragilisticexpialidocious tun" })
      )
    ).toEqual(sorted(longWord));
    // 31 bytes stays; 11 Devanagari code points are 33 bytes and go, and the
    // last term kept is the prefix.
    expect(ftsQuery("text", `${"a".repeat(31)} दुनियादुनियादु`)).toBe(
      `{text} : ("${"a".repeat(31)}"*)`
    );
  });
});

describe("meaning matches", () => {
  test("adds cards the cached ranking names, flagged, within the view", async () => {
    const page = await search({ searchQuery: "cold soup" });
    expect(ids(page)).toEqual(sorted(soup, meaningOnly));
    const byMeaning = page.page.find((entry) => entry._id === meaningOnly._id);
    expect(byMeaning?.matchedByMeaning).toBe(true);
    // A keyword-only search reads no ranking.
    expect(
      ids(await search({ searchQuery: "cold soup", mode: "keyword" }))
    ).toEqual(sorted(soup));
  });

  test("nonsense that only scores like every other card finds nothing", async () => {
    expect((await search({ searchQuery: "zxqvbnm" })).page).toEqual([]);
  });

  test("words that match nothing show only the cards close in meaning", async () => {
    const page = await search({ searchQuery: "frosty" });
    expect(ids(page)).toEqual(sorted(meaningOnly));
    expect(page.page[0]?.matchedByMeaning).toBe(true);
  });
});

describe("similar cards", () => {
  test("a like: search leaves out its card, the view and distant cards", async () => {
    const page = await search({ searchQuery: `like:${soup._id}` });
    expect(ids(page)).toEqual(sorted(tomatoes, meaningOnly));
    expect(page.page.every((entry) => entry.matchedByMeaning)).toBe(true);
  });

  test("Best match lists the closest first; newest reorders them", async () => {
    const order = async (sort: string) =>
      (await search({ searchQuery: `like:${soup._id}`, sort })).page.map(
        (entry) => entry._id
      );
    expect(await order("relevance")).toEqual([tomatoes._id, meaningOnly._id]);
    expect(await order("newest")).toEqual([meaningOnly._id, tomatoes._id]);
  });

  test("words beside like: must all be in a card", async () => {
    expect(
      ids(await search({ searchQuery: `like:${soup._id} growing balcony` }))
    ).toEqual(sorted(tomatoes));
    expect(
      ids(await search({ searchQuery: `like:${soup._id} balcony gazpacho` }))
    ).toEqual([]);
  });
});

describe("pages", () => {
  test("continue where the last one stopped, newest first", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const { body } = await call<Page>("cards:searchCardsPaginated", {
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
  });

  test("of a ranked search page by offset and end with a null cursor", async () => {
    const first = await search({ searchQuery: "tomato" }, 2);
    expect(first.isDone).toBe(false);
    const { body: second } = await call<Page>("cards:searchCardsPaginated", {
      searchQuery: "tomato",
      paginationOpts: { numItems: 2, cursor: first.continueCursor },
    });
    expect(second.isDone).toBe(true);
    expect(second.continueCursor).toBeNull();
    expect(
      [...first.page, ...second.page].map((entry) => entry._id).sort()
    ).toEqual(sorted(soup, tomatoes, pdf));
  });
});

describe("card links", () => {
  test("suggestions rank an exact title, a whole-word start, then a prefix", async () => {
    const { body } = await call<{ title: string }[]>(
      "cards:searchCardLinkSuggestions",
      { query: "sketch" }
    );
    expect(body.map((entry) => entry.title)).toEqual([
      "Sketch",
      "Sketch of the porch",
      "Sketchbook ideas",
      "A quick sketch",
    ]);
  });
});

describe("the reads around search", () => {
  test("answer a signed-out caller", async () => {
    expect(
      (
        await call(
          "cards:searchCardsPaginated",
          {
            paginationOpts: { numItems: 5, cursor: null },
          },
          null
        )
      ).body
    ).toEqual({ page: [], isDone: true, continueCursor: null });
    expect((await call("cards:searchCards", {}, null)).body).toEqual([]);
    expect(
      (await call("cards:similarAnchorSummary", { cardId: soup._id }, null))
        .body
    ).toEqual({ status: "unavailable" });
    const download = await call<{ code: string }>(
      "cards:getFileDownloadUrl",
      { cardId: pdf._id },
      null
    );
    expect(download.status).toBe(401);
    expect(download.body.code).toBe("UNAUTHENTICATED");
  });
});
