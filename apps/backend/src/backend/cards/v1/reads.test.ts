import { createHash } from "node:crypto";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { ReadEnv } from "../../reads/context";
import { bucketServing } from "../../test/coreOps";
import { callV1 } from "../../test/readCalls";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
} from "../../test/vaultScenario";
import { plausiblePublishedAt } from "./cardSerialize";
import { liveCards, MAX_LIVE_CARDS_LENGTH } from "./liveCards";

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

const searchDocument = (of: ReturnType<typeof card>) => {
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
  });
};

const soup = card({ content: "Tomato soup with basil", tags: ["recipes"] });
const bread = card({
  content: "Sourdough bread notes",
  tags: ["recipes"],
  metadataTitle: "Bread log",
  metadataTitleEdited: true,
  isFavorited: true,
});
const link = card({
  type: "link",
  content: "https://example.com/a",
  url: "https://example.com/a",
  urlHost: "example.com",
  urlKey: "example.com/a",
});
const linker = card({ content: `See [[Broth|teak:${soup.id}]]` });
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

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("cards", all);
      yield* world.put("cardSearchDocuments", all.map(searchDocument));
      yield* world.put("cardLinks", [
        doc("cardLinks", {
          fromCardId: linker.id,
          toCardId: soup.id,
          createdAt: saved,
        }),
      ]);
      yield* world.put("cardSearchTags", [
        ...[soup, bread].map((entry) =>
          doc("cardSearchTags", {
            cardId: entry.id,
            tag: "recipes",
            type: "text",
            isFavorited: (entry as { isFavorited?: true }).isFavorited,
            cardCreatedAt: entry.createdAt,
            cardSavedAt: entry.savedAt,
            sourceUpdatedAt: entry.updatedAt,
          })
        ),
      ]);
      yield* world.put("cardTombstones", [
        doc("cardTombstones", {
          cardId: tombstoneId,
          deletedAt: 50_000,
        }),
      ]);
    })
  )
);

const v1 = Effect.fnUntraced(function* (
  path: string,
  env: ReadEnv = world.env
) {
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
  return yield* callV1(
    world,
    operationId as "listCards",
    cardId ? { cardId } : {},
    url,
    { env }
  );
});

const ids = (body: { items: { id: string }[] }) =>
  body.items.map((item) => item.id);

describe("GET /v1/cards", () => {
  it.live("pages with its own cursor until the list ends", () =>
    Effect.gen(function* () {
      const first = yield* v1("/v1/cards?limit=3");
      expect(first.body.pageInfo.hasMore).toBe(true);
      const cursor = encodeURIComponent(first.body.pageInfo.nextCursor);
      const second = yield* v1(`/v1/cards?limit=3&cursor=${cursor}`);
      expect([...ids(first.body), ...ids(second.body)]).toEqual(
        live.map((c) => c.id)
      );
      expect(second.body.pageInfo).toEqual({
        hasMore: false,
        nextCursor: null,
      });
    })
  );

  it.live(
    "finds cards by any word, the last as a prefix, keeping filters",
    () =>
      Effect.gen(function* () {
        const found = yield* v1("/v1/cards?q=tomat&mode=keyword");
        expect(ids(found.body)).toEqual([soup.id]);
        expect(found.body.searchMode).toBe("keyword");
        expect(
          new Set(ids((yield* v1("/v1/cards?q=basil%20sourdo")).body))
        ).toEqual(new Set([soup.id, bread.id]));
        expect(
          ids((yield* v1("/v1/cards?q=tomato&archived=include")).body)
        ).toEqual([archived.id, soup.id]);
      })
  );

  it.live("says how it read the search", () =>
    Effect.gen(function* () {
      const found = yield* v1("/v1/cards?q=tomato%20tag:recipes%20-basil");
      expect(found.body.understood).toEqual({
        words: ["tomato"],
        phrases: [],
        filters: [
          { key: "tag", value: "recipes", query: "tag:recipes" },
          { key: "words", value: "basil", query: "-basil", excluded: true },
        ],
      });
      const dated = yield* v1(
        "/v1/cards?q=tomato%20january%201970&timeZone=UTC&mode=keyword"
      );
      expect(ids(dated.body)).toEqual([soup.id]);
      expect(dated.body.understood.date).toMatchObject({
        words: "january 1970",
        start: 0,
      });
      expect((yield* v1("/v1/cards")).body.understood).toBeUndefined();
    })
  );

  it.live("suggests the spelling that finds cards, never a hidden one's", () =>
    Effect.gen(function* () {
      const typo = yield* v1("/v1/cards?q=tomatto%20tag:recipes&mode=keyword");
      expect(ids(typo.body)).toEqual([]);
      expect(typo.body.didYouMean).toBe("tomato tag:recipes");
      const shuffled = yield* v1(
        "/v1/cards?q=tomatto&mode=keyword&sort=shuffle&shuffleSeed=7"
      );
      expect(shuffled.body.didYouMean).toBe("tomato");
      const dated = yield* v1(
        "/v1/cards?q=tomatto%20yesterday%20to%20today&timeZone=UTC"
      );
      expect(dated.body.didYouMean).toBeUndefined();
      const filtered = yield* v1("/v1/cards?q=tomatto%20type:image");
      expect(filtered.body.didYouMean).toBeUndefined();
      const secret = yield* v1("/v1/cards?q=secrte");
      expect(secret.body.didYouMean).toBeUndefined();
      const right = yield* v1("/v1/cards?q=tomato");
      expect(right.body.didYouMean).toBeUndefined();
    })
  );

  it.live("titles each card as the apps show it, with its text's start", () =>
    Effect.gen(function* () {
      const listed = (yield* v1("/v1/cards")).body.items as Record<
        string,
        unknown
      >[];
      const byId = new Map(listed.map((item) => [item.id, item]));
      expect(byId.get(soup.id)).toMatchObject({
        title: "Tomato soup with basil",
        previewText: "Tomato soup with basil",
        aspectRatio: null,
      });
      expect(byId.get(link.id)).toMatchObject({ title: "example.com" });
      expect(byId.get(linker.id)).toMatchObject({
        title: "See Broth",
        previewText: "See Broth",
      });
      const one = yield* v1(`/v1/cards/${soup.id}`);
      expect(one.body).toMatchObject({
        title: "Tomato soup with basil",
        previewText: "Tomato soup with basil",
        fileDuration: null,
        imageExif: null,
      });
    })
  );

  it.live("says when a title was typed", () =>
    Effect.gen(function* () {
      const listed = (yield* v1("/v1/cards")).body.items as Record<
        string,
        unknown
      >[];
      expect(listed.find((item) => item.id === bread.id)).toMatchObject({
        title: "Bread log",
        metadataTitleEdited: true,
      });
      expect((yield* v1(`/v1/cards/${soup.id}`)).body.metadataTitleEdited).toBe(
        false
      );
    })
  );

  it.live("refuses bad parameters as the API does", () =>
    Effect.gen(function* () {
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
        [
          "/v1/cards?createdAfter=yesterday",
          "Query parameter `createdAfter` must be a Unix time in milliseconds",
        ],
        ["/v1/cards/changes", "Query parameter `since` is required"],
        [
          "/v1/cards/changes?since=2026-01-01",
          "Query parameter `since` must be a Unix time in milliseconds",
        ],
      ];
      for (const [path, error] of cases) {
        expect(yield* v1(path)).toEqual({
          status: 400,
          body: { code: "INVALID_INPUT", error },
        });
      }
      expect((yield* v1("/v1/cards?folder=nope")).status).toBe(404);
    })
  );
});

describe("GET /v1/cards?id=", () => {
  it.live("answers exactly those cards outside Trash, in the order asked", () =>
    Effect.gen(function* () {
      const { body, status } = yield* v1(
        `/v1/cards?id=${hidden.id}&id=missing&id=${trashed.id}&id=${archived.id}&id=${soup.id}&id=${hidden.id}&include=metadata`
      );
      expect(status).toBe(200);
      expect(ids(body)).toEqual([hidden.id, archived.id, soup.id]);
      expect(body.pageInfo).toEqual({ hasMore: false, nextCursor: null });
      expect(body.items[2]).toHaveProperty("thumbnailUrl");
    })
  );

  it.live("refuses other parameters and more than 100 ids", () =>
    Effect.gen(function* () {
      const mixed = yield* v1(`/v1/cards?id=${soup.id}&q=tomato`);
      expect(mixed.status).toBe(400);
      expect(JSON.stringify(mixed.body)).toContain("`q`");
      const many = Array.from({ length: 101 }, (_, at) => `id=c${at}`).join(
        "&"
      );
      expect((yield* v1(`/v1/cards?${many}`)).status).toBe(400);
    })
  );
});

describe("GET /v1/cards/{cardId}?includeTrashed", () => {
  it.live("finds a card in Trash only when asked", () =>
    Effect.gen(function* () {
      expect((yield* v1(`/v1/cards/${trashed.id}`)).status).toBe(404);
      expect(
        (yield* v1(`/v1/cards/${trashed.id}?includeTrashed=false`)).status
      ).toBe(404);
      const found = yield* v1(`/v1/cards/${trashed.id}?includeTrashed=true`);
      expect(found.status).toBe(200);
      expect(found.body).toMatchObject({ id: trashed.id, isDeleted: true });
      expect(yield* v1(`/v1/cards/${trashed.id}?includeTrashed=yes`)).toEqual({
        status: 400,
        body: {
          code: "INVALID_INPUT",
          error: "Query parameter `includeTrashed` must be `true` or `false`",
        },
      });
    })
  );
});

describe("GET /v1/cards/changes", () => {
  it.live(
    "pages through tombstones one at a time, ties on deletion time included",
    () =>
      Effect.gen(function* () {
        const later = [
          doc("cardTombstones", {
            cardId: "k_gone_a",
            deletedAt: 60_000,
          }),
          doc("cardTombstones", {
            cardId: "k_gone_b",
            deletedAt: 60_000,
          }),
          doc("cardTombstones", {
            cardId: "k_gone_c",
            deletedAt: 70_000,
          }),
        ];
        yield* world.put("cardTombstones", later);
        const seen: string[] = [];
        let cursor = "";
        for (let page = 0; page < 10; page += 1) {
          const { body } = yield* v1(
            `/v1/cards/changes?since=55000&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`
          );
          seen.push(...body.deletedIds);
          if (!body.pageInfo.hasMore) {
            break;
          }
          cursor = body.pageInfo.nextCursor;
        }
        expect(seen).toEqual(["k_gone_a", "k_gone_b", "k_gone_c"]);
      })
  );
});

describe("GET /v1/cards/changes cursors", () => {
  it.live(
    "refuses a backend cursor whose position isn't the feed's shape",
    () =>
      Effect.gen(function* () {
        const inner = `tk1.${btoa(encodeURIComponent(JSON.stringify({})))}`;
        const cursor = btoa(
          JSON.stringify({ v: 2, phase: "cards", cursor: inner })
        );
        expect(
          yield* v1(
            `/v1/cards/changes?since=0&cursor=${encodeURIComponent(cursor)}`
          )
        ).toEqual({
          status: 400,
          body: {
            code: "INVALID_INPUT",
            error: "Query parameter `cursor` is invalid",
          },
        });
      })
  );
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
  const textRow = (of: { id: string }, kind: string, fields: object) =>
    doc("cardTextContents", {
      cardId: of.id,
      kind,
      ...fields,
    });
  const coreServing = (body: string): ReadEnv => ({
    ...world.env,
    BUCKET: bucketServing(body).bucket,
  });

  beforeEach(() =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* world.put("cards", [documentCard, articleCard]);
        yield* world.put("cardTextContents", [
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
      })
    )
  );

  it.live("reads a document's whole text from storage", () =>
    Effect.gen(function* () {
      expect(
        (yield* v1(`/v1/cards/${documentCard.id}/content`, coreServing(full)))
          .body
      ).toEqual({
        cardId: documentCard.id,
        kind: "document",
        text: full,
        charCount: full.length,
        truncated: false,
      });
    })
  );

  it.live(
    "falls back to the searchable start, truncated, when the text doesn't match its digest",
    () =>
      Effect.gen(function* () {
        const { body } = yield* v1(
          `/v1/cards/${documentCard.id}/content`,
          coreServing("Something else entirely")
        );
        expect(body).toMatchObject({
          text: "The whole document",
          truncated: true,
        });
      })
  );
});

describe("linkPublishedAt", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");

  it("reads the date a page gives and returns it as an ISO time", () => {
    expect(plausiblePublishedAt("2024-03-05", now)).toBe(
      "2024-03-05T00:00:00.000Z"
    );
    expect(plausiblePublishedAt(" Tue, 05 Mar 2024 10:30:00 GMT ", now)).toBe(
      "2024-03-05T10:30:00.000Z"
    );
    expect(plausiblePublishedAt("2024-03-05T10:30:00+05:30", now)).toBe(
      "2024-03-05T05:00:00.000Z"
    );
  });

  it("drops a date it can't read, one before 1990 or one over 36 hours ahead", () => {
    expect(plausiblePublishedAt(undefined, now)).toBeNull();
    expect(plausiblePublishedAt("  ", now)).toBeNull();
    expect(plausiblePublishedAt("last Tuesday", now)).toBeNull();
    expect(plausiblePublishedAt("1989-12-31", now)).toBeNull();
    expect(plausiblePublishedAt("1990-01-01", now)).toBe(
      "1990-01-01T00:00:00.000Z"
    );
    expect(plausiblePublishedAt("2026-12-08T23:59:00Z", now)).toBe(
      "2026-12-08T23:59:00.000Z"
    );
    expect(plausiblePublishedAt("2026-12-09T00:01:00Z", now)).toBeNull();
  });
});

describe("cards in live changes", () => {
  const read = (cardIds: string[], env: ReadEnv = world.env) =>
    liveCards({ env, vault: world.stores.vault })(
      cardIds,
      "https://api.teak.test/app/live"
    );

  it.live("each is what getCard answers, trashed ones too", () =>
    Effect.gen(function* () {
      const { cards, deletedIds } = yield* read([
        soup.id,
        trashed.id,
        tombstoneId,
      ]);
      const soupRead = yield* v1(`/v1/cards/${soup.id}`);
      const trashedRead = yield* v1(
        `/v1/cards/${trashed.id}?includeTrashed=true`
      );
      expect(JSON.parse(JSON.stringify(cards))).toEqual([
        soupRead.body,
        trashedRead.body,
      ]);
      expect(soupRead.body.backlinks).toHaveLength(1);
      expect(deletedIds).toEqual([tombstoneId]);
    })
  );

  it.live("one too long for a message is left for the app to read", () =>
    Effect.gen(function* () {
      const long = card({ content: "a".repeat(MAX_LIVE_CARDS_LENGTH) });
      yield* world.put("cards", [long]);
      const { cards, deletedIds } = yield* read([long.id, bread.id]);
      expect((cards as { id: string }[]).map(({ id }) => id)).toEqual([
        bread.id,
      ]);
      expect(deletedIds).toEqual([]);
    })
  );

  it.live("a failed read leaves the change with its ids alone", () =>
    Effect.gen(function* () {
      const file = card({
        type: "image",
        content: "",
        fileKey: `users/${TEAK_USER}/a.png`,
      });
      yield* world.put("cards", [file]);
      const { FILES_SIGNING_SECRET: _secret, ...env } = world.env;
      const answer = yield* read([file.id], env);
      expect(answer).toEqual({});
    })
  );

  it.live("one says what the changes feed says of it, for the app's copy", () =>
    Effect.gen(function* () {
      const feed = yield* v1("/v1/cards/changes?since=0&limit=100");
      const items = feed.body.items as { id: string }[];
      const { cards } = yield* read(items.slice(0, 5).map(({ id }) => id));
      const brought = JSON.parse(JSON.stringify(cards)) as { id: string }[];
      expect(brought.length).toBeGreaterThan(1);
      for (const card of brought) {
        const {
          backlinks: _backlinks,
          backlinksTruncated: _backlinksTruncated,
          links: _links,
          linksTruncated: _linksTruncated,
          ...rest
        } = card as Record<string, unknown>;
        expect(rest).toEqual(items.find(({ id }) => id === card.id));
      }
    })
  );
});
