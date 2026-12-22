import { setSystemTime, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "@teak/effect-test";
import { anchorContext } from "@teak/shared/highlights/anchor";
import { markdownToReaderText } from "@teak/shared/highlights/readerText";
import { Effect } from "effect";
import { insertCard, type NewCard } from "../cards/cardWrites";
import { bucketServing } from "../test/coreOps";
import { callV1, session } from "../test/readCalls";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents, writeApp, writeV1 } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { vaultWrite } from "../writes/run";

const ARTICLE = [
  "# Gardens",
  "",
  "Plant marigolds around the tomatoes. Water in the morning.",
  "",
  "In summer, water in the morning again. Mulch keeps the soil cool.",
].join("\n");
const TEXT = markdownToReaderText(ARTICLE, { title: "Gardens" });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const TEXT_KEY = `users/${TEAK_USER}/cards/a/article-text/r1-${sha(ARTICLE)}.md`;

let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

const insert = (fields: Partial<NewCard>) =>
  vaultWrite(
    world.writeStores,
    {
      env: world.env,
      global: world.writeStores.global,
      now: Date.now(),
      teakUserId: TEAK_USER,
    },
    (ctx) =>
      insertCard(
        ctx,
        {
          type: "link",
          content: "https://example.com/gardens",
          url: "https://example.com/gardens",
          metadataTitle: "Gardens",
          article: {
            status: "ready",
            textKey: TEXT_KEY,
            imageKeys: [],
            wordCount: 20,
            readingMinutes: 1,
            title: "Gardens",
            extractedAt: 1000,
          },
          createdAt: 1000,
          updatedAt: 1000,
          ...fields,
        } as NewCard,
        { hasPremium: true }
      )
  );

const span = (quote: string, nth = 0) => {
  let start = -1;
  for (let seen = 0; seen <= nth; seen += 1) {
    start = TEXT.indexOf(quote, start + 1);
  }
  if (start < 0) {
    throw new Error(`not in the article: ${quote}`);
  }
  const end = start + quote.length;
  return { quote, start, end, ...anchorContext(TEXT, start, end) };
};

const create = (
  cardId: string,
  quote: string,
  extra: { nth?: number; note?: string; articleKey?: string } = {}
) =>
  writeApp(world, "highlight/highlights:create", {
    cardId,
    articleKey: extra.articleKey ?? TEXT_KEY,
    ...span(quote, extra.nth),
    ...(extra.note === undefined ? {} : { note: extra.note }),
  });

const updateNote = (highlightId: string, note: string | null) =>
  writeApp(world, "highlight/highlights:updateNote", { highlightId, note });

const card = (id: string) =>
  documents(world, vault.cards).find((row) => row._id === id);

const rows = () => documents(world, vault.highlights);

const events = (name: string) =>
  documents(world, vault.workflowDispatches)
    .filter((row) => row.kind === "analyticsEvent" && row.params.event === name)
    .map((row) => row.params.properties);

const serveArticle = (body = ARTICLE) => {
  world.env.BUCKET = bucketServing(body).bucket;
};

describe("making highlights", () => {
  it.live(
    "the same passage again is one highlight, and takes a note only when it has none",
    () =>
      Effect.gen(function* () {
        const id = yield* Effect.flatMap(insert({}), (id) =>
          Effect.promise(() =>
            Effect.runPromise(create(id, "Mulch keeps")).then(
              (answer) => answer.body.highlight.cardId
            )
          )
        );
        const again = yield* create(id, "Mulch keeps");
        expect(again.body).toMatchObject({ created: false, merged: false });
        expect(rows()).toHaveLength(1);
        expect(
          (yield* create(id, "Mulch keeps", { note: "  first  " })).body
            .highlight.note
        ).toBe("first");
        expect(
          (yield* create(id, "Mulch keeps", { note: "second" })).body.highlight
            .note
        ).toBe("first");
        expect(events("highlight_note_saved")).toEqual([
          { surface: "backend", cleared: false, source: "reader" },
        ]);
        expect(card(id)?.highlightCount).toBe(1);
      })
  );

  it.live(
    "overlapping highlights merge into one spanning them all, keeping the oldest note",
    () =>
      Effect.gen(function* () {
        const id = yield* insert({});
        yield* create(id, "Plant marigolds around", { note: "oldest" });
        yield* create(id, "the tomatoes. Water", { note: "newer" });
        const merged = yield* create(id, "around the tomatoes");
        expect(merged.body).toMatchObject({
          created: false,
          merged: true,
          highlight: {
            quote: "Plant marigolds around the tomatoes. Water",
            start: span("Plant marigolds").start,
            end: span("tomatoes. Water").end,
            note: "oldest",
          },
        });
        expect(rows()).toHaveLength(1);
        expect(card(id)?.highlightCount).toBe(1);
        expect(events("highlight_created").at(-1)).toEqual({
          surface: "backend",
          merged: true,
          source: "reader",
        });
      })
  );

  it.live(
    "refuses another article's offsets, a long note, bad offsets, no article and a missing card",
    () =>
      Effect.gen(function* () {
        const id = yield* insert({});
        expect(
          yield* create(id, "Mulch", { articleKey: "users/x/other.md" })
        ).toMatchObject({
          status: 409,
          body: {
            code: "CONFLICT",
            error:
              "This card's saved article changed while you highlighted. Try again.",
          },
        });
        expect(
          yield* create(id, "Mulch", { note: "n".repeat(2001) })
        ).toMatchObject({
          status: 400,
          body: {
            code: "INVALID_INPUT",
            error: "Notes on highlights can be up to 2,000 characters",
          },
        });
        expect(
          yield* writeApp(world, "highlight/highlights:create", {
            cardId: id,
            articleKey: TEXT_KEY,
            quote: "Mulch",
            start: 0,
            end: 3,
          })
        ).toMatchObject({
          status: 400,
          body: { error: "The highlight's offsets don't match its quote" },
        });
        const note = yield* insert({ type: "text", content: "a note" });
        expect(yield* create(note, "Mulch")).toMatchObject({
          status: 409,
          body: {
            code: "NO_ARTICLE",
            error: "This card has no saved article to highlight",
          },
        });
        expect(
          yield* create("k0000000000000000000000000000zzz", "Mulch")
        ).toMatchObject({
          status: 404,
          body: { code: "NOT_FOUND", error: "Card not found" },
        });
        expect(rows()).toEqual([]);
        expect(card(id)?.hasHighlights).toBeUndefined();
      })
  );

  it.live(
    "a card holds 200 highlights; an overlapping one still merges at the cap",
    () =>
      Effect.gen(function* () {
        const id = yield* insert({ hasHighlights: true, highlightCount: 200 });
        const waiting = Array.from({ length: 199 }, (_, index) =>
          doc("highlights", {
            cardId: id,
            quote: `imported ${index}`,
            unanchored: true,
            source: "import",
            createdAt: index,
            updatedAt: index,
          })
        );
        const anchored = doc("highlights", {
          cardId: id,
          ...span("Plant marigolds"),
          source: "reader",
          createdAt: 500,
          updatedAt: 500,
        });
        yield* world.put("highlights", [...waiting, anchored]);

        expect(yield* create(id, "Mulch keeps")).toMatchObject({
          status: 409,
          body: {
            code: "HIGHLIGHT_LIMIT",
            error: "This card has 200 highlights, the most it can hold",
            data: { limit: 200 },
          },
        });
        const merged = yield* create(id, "marigolds around");
        expect(merged.body).toMatchObject({
          merged: true,
          highlight: { _id: anchored._id, quote: "Plant marigolds around" },
        });
        expect(rows()).toHaveLength(200);
        expect(card(id)?.highlightCount).toBe(200);
      })
  );

  it.live(
    "a card's first highlight drops a page from the extension no run is archiving",
    () =>
      Effect.gen(function* () {
        const pending = `users/${TEAK_USER}/cards/pending/page-snapshot/page.html`;
        const id = yield* insert({
          pendingPageSnapshotKey: pending,
          pendingPageSnapshotAt: 1000,
          pageArchive: {
            bytes: 2048,
            capturedAt: 1000,
            kind: "full",
            source: "server",
            sourceUrl: "https://example.com/gardens",
            storageKey: `users/${TEAK_USER}/cards/a/page-archive/r1.html`,
          },
        } as Partial<NewCard>);
        yield* create(id, "Mulch keeps");
        expect(card(id)?.pendingPageSnapshotKey).toBeUndefined();
        expect(card(id)?.pendingPageSnapshotAt).toBeUndefined();
        expect(
          documents(world, vault.workflowDispatches).filter(
            (row) => row.kind === "deleteObjects"
          )
        ).toMatchObject([{ keys: [pending], state: "pending" }]);
      })
  );
});

describe("notes and removal", () => {
  it.live("removing the last highlight clears the card's flag and count", () =>
    Effect.gen(function* () {
      const id = yield* insert({});
      const first = (yield* create(id, "Mulch keeps")).body.highlight;
      const second = (yield* create(id, "Plant marigolds")).body.highlight;
      yield* writeApp(world, "highlight/highlights:remove", {
        highlightId: first._id,
      });
      expect(card(id)).toMatchObject({
        hasHighlights: true,
        highlightCount: 1,
      });
      const removed = yield* writeApp(world, "highlight/highlights:remove", {
        highlightId: second._id,
      });
      expect(removed).toMatchObject({ status: 200, body: second });
      expect(rows()).toEqual([]);
      expect(card(id)?.hasHighlights).toBeUndefined();
      expect(card(id)?.highlightCount).toBeUndefined();
      expect(events("highlight_removed")).toHaveLength(2);
    })
  );

  it.live(
    "past 120 writes a minute the next is RATE_LIMITED, until a token refills",
    () =>
      Effect.gen(function* () {
        // The bucket refills two tokens a second, so the writes share one frozen
        // instant: on a slow machine 120 real writes take long enough to earn
        // tokens back, and the 121st would pass.
        const start = Date.now();
        setSystemTime(new Date(start));
        yield* Effect.gen(function* () {
          const id = yield* insert({});
          const highlightId = (yield* create(id, "Mulch keeps")).body.highlight
            ._id;
          for (let index = 1; index < 120; index += 1) {
            expect(
              (yield* updateNote(highlightId, `note ${index}`)).status
            ).toBe(200);
          }
          const refused = yield* updateNote(highlightId, "one too many");
          expect(refused).toMatchObject({
            status: 429,
            body: {
              code: "RATE_LIMITED",
              error: "Too many changes. Try again in a moment.",
              data: { limit: 120 },
            },
          });
          expect(refused.headers.get("Retry-After")).toBe("1");
          expect(rows()[0]?.note).toBe("note 119");
          setSystemTime(new Date(start + 500));
          expect((yield* updateNote(highlightId, "refilled")).status).toBe(200);
          expect((yield* updateNote(highlightId, "too soon")).status).toBe(429);
          expect(rows()[0]?.note).toBe("refilled");
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              setSystemTime();
            })
          )
        );
      })
  );

  it.live(
    "signed out is UNAUTHENTICATED; a missing highlight is NOT_FOUND",
    () =>
      Effect.gen(function* () {
        const id = yield* insert({});
        yield* world.put("highlights", [
          doc("highlights", {
            cardId: id,
            quote: "mine",
            unanchored: true,
            source: "reader",
            createdAt: 1,
            updatedAt: 1,
          }),
        ]);
        const existing = rows()[0]?._id as string;
        expect(
          yield* writeApp(
            world,
            "highlight/highlights:remove",
            { highlightId: existing },
            { teakUserId: null }
          )
        ).toMatchObject({ status: 401, body: { code: "UNAUTHENTICATED" } });
        for (const highlightId of ["not-an-id"]) {
          expect(yield* updateNote(highlightId, "mine")).toMatchObject({
            status: 404,
            body: { code: "NOT_FOUND", error: "Highlight not found" },
          });
        }
        expect(
          yield* writeApp(world, "highlight/highlights:updateNote", {
            highlightId: existing,
          })
        ).toMatchObject({ status: 400, body: { code: "INVALID_INPUT" } });
        expect(rows()).toHaveLength(1);
      })
  );
});

describe("/v1 highlights", () => {
  it.live(
    "refuses bad bodies, a missing quote, an unreadable article and a card without one",
    () =>
      Effect.gen(function* () {
        const id = yield* insert({});
        const post = (body: unknown, cardId = id) =>
          writeV1(world, "createHighlight", { params: { cardId }, body });
        serveArticle();
        expect(yield* post([])).toMatchObject({
          status: 400,
          body: { code: "INVALID_INPUT", error: "Send a JSON object" },
        });
        expect(yield* post({ quote: "  " })).toMatchObject({
          status: 400,
          body: { error: "`quote` must be the text to highlight" },
        });
        expect(yield* post({ quote: "Mulch", note: 4 })).toMatchObject({
          status: 400,
          body: { error: "`note` must be a string" },
        });
        expect(yield* post({ quote: "zebras" })).toMatchObject({
          status: 422,
          body: {
            code: "QUOTE_NOT_FOUND",
            error: "The quote isn't in this card's saved article",
          },
        });
        expect(
          yield* post({ quote: "Mulch" }, "k0000000000000000000000000000zzz")
        ).toMatchObject({ status: 404, body: { error: "Card not found" } });
        const note = yield* insert({ type: "text", content: "a note" });
        expect(yield* post({ quote: "Mulch" }, note)).toMatchObject({
          status: 409,
          body: { code: "NO_ARTICLE" },
        });

        serveArticle("Not the article it was saved as");
        const warn = spyOn(console, "warn").mockImplementation(() => undefined);
        yield* Effect.gen(function* () {
          expect(yield* post({ quote: "Mulch" })).toMatchObject({
            status: 503,
            body: {
              code: "SERVICE_UNAVAILABLE",
              error: "The saved article couldn't be read. Try again.",
            },
          });
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              warn.mockRestore();
            })
          )
        );
        expect(rows()).toEqual([]);
      })
  );

  it.live("a Teak app highlights the span it measured, in the reader", () =>
    Effect.gen(function* () {
      const id = yield* insert({});
      const post = (body: Record<string, unknown>) =>
        writeV1(world, "createHighlight", {
          params: { cardId: id },
          body,
          session: session(),
        });
      const marigolds = span("marigolds around");
      expect(yield* post({ ...marigolds, articleKey: TEXT_KEY })).toMatchObject(
        {
          status: 201,
          body: {
            articleKey: TEXT_KEY,
            start: marigolds.start,
            end: marigolds.end,
            prefix: marigolds.prefix,
            suffix: marigolds.suffix,
            anchored: true,
            merged: false,
            source: "reader",
          },
        }
      );
      expect(events("highlight_created")).toEqual([
        { merged: false, source: "reader", surface: "backend" },
      ]);
      const wider = span("Plant marigolds");
      expect(yield* post({ ...wider, articleKey: TEXT_KEY })).toMatchObject({
        status: 200,
        body: { merged: true, quote: "Plant marigolds around" },
      });
      expect(
        yield* post({ ...span("Mulch"), articleKey: "users/x/old.md" })
      ).toMatchObject({ status: 409, body: { code: "CONFLICT" } });
      expect(
        yield* post({ quote: "Mulch", articleKey: TEXT_KEY, start: 3 })
      ).toMatchObject({
        status: 400,
        body: { error: "Send `articleKey`, `start` and `end` together" },
      });
      expect(rows()).toHaveLength(1);
    })
  );
});

describe("searching highlights", () => {
  const search = Effect.fnUntraced(function* (q: string) {
    return (yield* callV1(
      world,
      "listLibraryCards",
      {},
      `https://api.teakvault.com/v1/cards/library?q=${encodeURIComponent(q)}`,
      { caller: session() }
    )).body.items as { highlightMatch?: unknown; id: string }[];
  });

  it.live(
    "finds a card by its highlights and notes, and names the passage that matched",
    () =>
      Effect.gen(function* () {
        const id = yield* insert({});
        const other = yield* insert({
          content: "https://example.com/other",
          url: "https://example.com/other",
          metadataTitle: "Other",
        });
        expect(yield* search("mulch")).toEqual([]);

        const highlight = (yield* create(id, "Mulch keeps the soil cool")).body
          .highlight;
        yield* create(other, "Plant marigolds");
        const byQuote = yield* search("MÚLCH");
        expect(byQuote.map((card) => card.id)).toEqual([id]);
        expect(byQuote[0]?.highlightMatch).toEqual({
          field: "quote",
          highlightId: highlight._id,
          matchEnd: 5,
          matchStart: 0,
          text: "Mulch keeps the soil cool",
        });

        yield* updateNote(highlight._id, "Try compost before summer");
        const byNote = yield* search("compost");
        expect(byNote.map((card) => card.id)).toEqual([id]);
        expect(byNote[0]?.highlightMatch).toMatchObject({
          field: "note",
          matchStart: 4,
          matchEnd: 11,
          text: "Try compost before summer",
        });
        expect((yield* search("gardens"))[0]).not.toHaveProperty(
          "highlightMatch"
        );

        yield* updateNote(highlight._id, null);
        expect(yield* search("compost")).toEqual([]);
        yield* writeApp(world, "highlight/highlights:remove", {
          highlightId: highlight._id,
        });
        expect(yield* search("mulch")).toEqual([]);
        expect((yield* search("marigolds")).map((card) => card.id)).toEqual([
          other,
        ]);
      })
  );
});
