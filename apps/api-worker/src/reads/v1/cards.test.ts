import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
} from "../../test/vaultScenario";
import type { ReadEnv } from "../context";
import { serveRead } from "../serve";

// The `/v1` card reads on a seeded vault, as an API client sees them: which
// cards a listing and its filters keep, that a cursor continues where a page
// stopped, keyword search, shuffles, the changes feed, the duplicate check,
// one card with its links, its stored text, and the API's refusals.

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

const searchDocument = (of: ReturnType<typeof card>) => {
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
  });
};

const soup = card({ content: "Tomato soup with basil", tags: ["recipes"] });
const bread = card({
  content: "Sourdough bread notes",
  tags: ["recipes"],
  isFavorited: true,
});
const link = card({
  type: "link",
  content: "https://example.com/a",
  url: "https://example.com/a",
  urlHost: "example.com",
  urlKey: "example.com/a",
});
const linker = card({ content: `See [[Broth|teak:${soup._id}]]` });
const archived = card({ content: "Archived tomato plan", isArchived: true });
const trashed = card({
  content: "Old tomato list",
  isDeleted: true,
  deletedAt: 1,
});
const hidden = card({ content: "Tomato secret", isHidden: true });
const all = [soup, bread, link, linker, archived, trashed, hidden];
const live = [linker, link, bread, soup];
const tombstoneId = "k_gone_for_good";

beforeAll(async () => {
  world = await scenario();
  await world.put("cards", all);
  await world.put("cardSearchDocuments", all.map(searchDocument));
  await world.put("cardLinks", [
    doc("cardLinks", {
      userId: TEAK_USER,
      fromCardId: linker._id,
      toCardId: soup._id,
      createdAt: saved,
    }),
  ]);
  await world.put("cardSearchTags", [
    ...[soup, bread].map((entry) =>
      doc("cardSearchTags", {
        cardId: entry._id,
        userId: TEAK_USER,
        tag: "recipes",
        type: "text",
        isFavorited: (entry as { isFavorited?: true }).isFavorited,
        cardCreatedAt: entry.createdAt,
        cardSavedAt: entry.savedAt,
        sourceUpdatedAt: entry.updatedAt,
        syncGeneration: 1,
      })
    ),
  ]);
  await world.put("cardTombstones", [
    doc("cardTombstones", {
      userId: TEAK_USER,
      cardId: tombstoneId,
      deletedAt: 50_000,
    }),
  ]);
});

const v1 = async (path: string, env: ReadEnv = world.env) => {
  const url = `https://api.teak.test${path}`;
  const { pathname } = new URL(url);
  const [, , resource, cardId, rest] = pathname.split("/");
  let operationId = "listCards";
  if (cardId === "changes") {
    operationId = "listCardChanges";
  } else if (cardId === "duplicate") {
    operationId = "findDuplicateCard";
  } else if (cardId) {
    operationId = rest === "content" ? "getCardContent" : "getCard";
  }
  expect(resource).toBe("cards");
  const answer = await serveRead(world.stores, env, {
    kind: "v1",
    operationId: operationId as "listCards",
    params: cardId ? { cardId } : {},
    teakUserId: TEAK_USER,
    url,
  });
  return {
    status: answer.status,
    body: JSON.parse(answer.body) as any,
  };
};

const ids = (body: { items: { id: string }[] }) =>
  body.items.map((item) => item.id);

describe("GET /v1/cards", () => {
  test("lists live cards newest first, and oldest first on request", async () => {
    expect(ids((await v1("/v1/cards")).body)).toEqual(live.map((c) => c._id));
    expect(ids((await v1("/v1/cards?sort=oldest")).body)).toEqual(
      [...live].reverse().map((c) => c._id)
    );
  });

  test("pages with its own cursor until the list ends", async () => {
    const first = await v1("/v1/cards?limit=3");
    expect(first.body.pageInfo.hasMore).toBe(true);
    const cursor = encodeURIComponent(first.body.pageInfo.nextCursor);
    const second = await v1(`/v1/cards?limit=3&cursor=${cursor}`);
    expect([...ids(first.body), ...ids(second.body)]).toEqual(
      live.map((c) => c._id)
    );
    expect(second.body.pageInfo).toEqual({ hasMore: false, nextCursor: null });
  });

  test("filters by favourite, type, archive and Trash", async () => {
    expect(ids((await v1("/v1/cards?favorited=true")).body)).toEqual([
      bread._id,
    ]);
    expect(ids((await v1("/v1/cards?type=link")).body)).toEqual([link._id]);
    expect(ids((await v1("/v1/cards?archived=only")).body)).toEqual([
      archived._id,
    ]);
    expect(ids((await v1("/v1/cards?trashed=true")).body)).toEqual([
      trashed._id,
    ]);
  });

  test("finds cards by any word, the last as a prefix, keeping filters", async () => {
    const found = await v1("/v1/cards?q=tomat&mode=keyword");
    expect(ids(found.body)).toEqual([soup._id]);
    expect(found.body.searchMode).toBe("keyword");
    expect(new Set(ids((await v1("/v1/cards?q=basil%20sourdo")).body))).toEqual(
      new Set([soup._id, bread._id])
    );
    expect(ids((await v1("/v1/cards?q=tomato&archived=include")).body)).toEqual(
      [archived._id, soup._id]
    );
  });

  test("answers keyword results when search by meaning is unavailable", async () => {
    const found = await v1("/v1/cards?q=soup");
    expect(ids(found.body)).toEqual([soup._id]);
    expect(found.body.searchMode).toBe("keyword");
  });

  test("lists a tag's cards and pages through them", async () => {
    const first = await v1("/v1/cards?tag=recipes&limit=1");
    expect(ids(first.body)).toEqual([bread._id]);
    const cursor = encodeURIComponent(first.body.pageInfo.nextCursor);
    const second = await v1(`/v1/cards?tag=recipes&limit=1&cursor=${cursor}`);
    expect(ids(second.body)).toEqual([soup._id]);
    expect(second.body.pageInfo.hasMore).toBe(false);
  });

  test("shuffles the same way for a seed, every card once", async () => {
    const first = ids((await v1("/v1/cards?sort=shuffle&shuffleSeed=11")).body);
    const again = ids((await v1("/v1/cards?sort=shuffle&shuffleSeed=11")).body);
    expect(again).toEqual(first);
    expect(new Set(first)).toEqual(new Set(live.map((c) => c._id)));
  });

  test("adds what include asks for", async () => {
    const { body } = await v1("/v1/cards?include=content&limit=1");
    expect(body.items[0].content).toBe(linker.content);
    expect(body.items[0].fileUrl).toBeUndefined();
  });

  test("refuses bad parameters as the API does", async () => {
    const cases: [string, string][] = [
      [
        "/v1/cards?limit=0",
        "Query parameter `limit` must be a whole number from 1 to 100",
      ],
      [
        "/v1/cards?sort=shuffle",
        "Query parameter `shuffleSeed` is required with `sort=shuffle` and must be a whole number from 0 to 2147483647",
      ],
      [
        "/v1/cards?include=everything",
        "Query parameter `include` must contain only: content, metadata, processing",
      ],
      ["/v1/cards?cursor=not-ours", "Query parameter `cursor` is invalid"],
    ];
    for (const [path, error] of cases) {
      expect(await v1(path)).toEqual({
        status: 400,
        body: { code: "INVALID_INPUT", error },
      });
    }
    expect((await v1("/v1/cards?folder=nope")).status).toBe(404);
  });
});

describe("GET /v1/cards/changes", () => {
  test("lists changed cards, then cards deleted in Trash and for good", async () => {
    const { body } = await v1("/v1/cards/changes?since=0");
    expect(new Set(ids(body))).toEqual(
      new Set([...live, archived, hidden].map((c) => c._id))
    );
    expect(body.deletedIds).toEqual([trashed._id, tombstoneId]);
    expect(body.pageInfo.hasMore).toBe(false);
  });

  test("continues from its cursor", async () => {
    const first = await v1("/v1/cards/changes?since=0&limit=4");
    const cursor = encodeURIComponent(first.body.pageInfo.nextCursor);
    const rest = await v1(
      `/v1/cards/changes?since=0&limit=10&cursor=${cursor}`
    );
    expect(
      [
        ...ids(first.body),
        ...first.body.deletedIds,
        ...ids(rest.body),
        ...rest.body.deletedIds,
      ].length
    ).toBe(all.length + 1);
  });

  test("pages through tombstones one at a time, ties on deletion time included", async () => {
    const later = [
      doc("cardTombstones", {
        userId: TEAK_USER,
        cardId: "k_gone_a",
        deletedAt: 60_000,
      }),
      doc("cardTombstones", {
        userId: TEAK_USER,
        cardId: "k_gone_b",
        deletedAt: 60_000,
      }),
      doc("cardTombstones", {
        userId: TEAK_USER,
        cardId: "k_gone_c",
        deletedAt: 70_000,
      }),
    ];
    await world.put("cardTombstones", later);
    const seen: string[] = [];
    let cursor = "";
    for (let page = 0; page < 10; page += 1) {
      const { body } = await v1(
        `/v1/cards/changes?since=55000&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`
      );
      seen.push(...body.deletedIds);
      if (!body.pageInfo.hasMore) {
        break;
      }
      cursor = body.pageInfo.nextCursor;
    }
    expect(seen).toEqual(["k_gone_a", "k_gone_b", "k_gone_c"]);
  });
});

describe("GET /v1/cards/{cardId} and friends", () => {
  test("answers a card with its links and backlinks", async () => {
    const { status, body } = await v1(`/v1/cards/${soup._id}`);
    expect(status).toBe(200);
    expect(body.id).toBe(soup._id);
    expect(body.backlinks.map((item: { id: string }) => item.id)).toEqual([
      linker._id,
    ]);
    const linking = await v1(`/v1/cards/${linker._id}`);
    expect(linking.body.links).toEqual([
      { id: soup._id, missing: false, title: soup.content, type: "text" },
    ]);
  });

  test("treats a card in Trash, or no card, as not found", async () => {
    for (const id of [trashed._id, "not-a-card"]) {
      expect(await v1(`/v1/cards/${id}`)).toEqual({
        status: 404,
        body: { code: "NOT_FOUND", error: "Card not found" },
      });
    }
  });

  test("answers a note's own text, and no text for a link", async () => {
    expect((await v1(`/v1/cards/${soup._id}/content`)).body).toEqual({
      cardId: soup._id,
      kind: "content",
      text: soup.content,
      charCount: soup.content.length,
      truncated: false,
    });
    expect((await v1(`/v1/cards/${link._id}/content`)).body.code).toBe(
      "NO_CONTENT"
    );
    expect((await v1(`/v1/cards/${soup._id}/content?kind=x`)).status).toBe(400);
  });

  test("finds a live card saved from the same link", async () => {
    expect(
      (await v1("/v1/cards/duplicate?url=https%3A%2F%2Fexample.com%2Fa")).body
    ).toEqual({ cardId: link._id });
    expect((await v1("/v1/cards/duplicate?url=ftp%3A%2F%2Fx")).status).toBe(
      400
    );
  });
});

describe("GET /v1/cards/changes cursors", () => {
  test("refuses a teak-api cursor whose position isn't the feed's shape", async () => {
    const inner = `tk1.${btoa(encodeURIComponent(JSON.stringify({})))}`;
    const cursor = btoa(
      JSON.stringify({ v: 2, phase: "cards", cursor: inner })
    );
    expect(
      await v1(`/v1/cards/changes?since=0&cursor=${encodeURIComponent(cursor)}`)
    ).toEqual({
      status: 400,
      body: {
        code: "INVALID_INPUT",
        error: "Query parameter `cursor` is invalid",
      },
    });
  });
});

describe("GET /v1/cards/{cardId}/content from storage", () => {
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const full = "The whole document, past its searchable start.";
  const textKey = `users/${TEAK_USER}/document-text/${sha(full)}.txt`;
  const documentCard = card({ type: "document", hasExtractedText: true });
  const markdown = "An article. ![](teak-image:0)";
  const articleKey = `users/${TEAK_USER}/cards/a/article-text/r1-${sha(markdown)}.md`;
  const imageKey = `users/${TEAK_USER}/cards/a/article-image/r1-${sha("img")}.webp`;
  const articleCard = card({
    type: "link",
    url: "https://example.com/story",
    article: {
      status: "ready",
      textKey: articleKey,
      imageKeys: [imageKey],
      wordCount: 2,
      readingMinutes: 1,
      extractedAt: 1,
    },
  });
  const textRow = (of: { _id: string }, kind: string, fields: object) =>
    doc("cardTextContents", {
      cardId: of._id,
      userId: TEAK_USER,
      kind,
      ...fields,
    });
  /** The Core Worker, serving `body` for every stored object. */
  const coreServing = (body: string): ReadEnv => ({
    ...world.env,
    CORE: {
      fetch: () => Promise.resolve(new Response(body)),
    } as unknown as Fetcher,
  });

  beforeAll(async () => {
    await world.put("cards", [documentCard, articleCard]);
    await world.put("cardTextContents", [
      textRow(documentCard, "document", {
        text: "The whole document",
        sourceKey: textKey,
        charCount: full.length,
        truncated: false,
      }),
      textRow(articleCard, "article", {
        text: "An article.",
        charCount: markdown.length,
        truncated: false,
      }),
    ]);
  });

  test("reads a document's whole text from storage", async () => {
    expect(
      (await v1(`/v1/cards/${documentCard._id}/content`, coreServing(full)))
        .body
    ).toEqual({
      cardId: documentCard._id,
      kind: "document",
      text: full,
      charCount: full.length,
      truncated: false,
    });
  });

  test("falls back to the searchable start, truncated, when the text doesn't match its digest", async () => {
    const { body } = await v1(
      `/v1/cards/${documentCard._id}/content`,
      coreServing("Something else entirely")
    );
    expect(body).toMatchObject({ text: "The whole document", truncated: true });
  });

  test("reads an article with its images signed", async () => {
    const { body } = await v1(
      `/v1/cards/${articleCard._id}/content`,
      coreServing(markdown)
    );
    expect(body.kind).toBe("article");
    expect(body.text).toStartWith(
      "An article. ![](https://files.example.test/"
    );
    expect(body.text).toContain(imageKey);
  });

  test("logs an article image it can't sign, as Convex does", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const { body } = await v1(`/v1/cards/${articleCard._id}/content`, {
        ...world.env,
        FILES_SIGNING_SECRET: undefined,
      });
      expect(body).toMatchObject({ text: "An article.", truncated: true });
      expect(warn).toHaveBeenCalledWith(
        "[publicApi] article image unavailable",
        { error: "files_worker_not_configured" }
      );
    } finally {
      warn.mockRestore();
    }
  });
});
