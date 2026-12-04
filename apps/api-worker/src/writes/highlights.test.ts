import {
  beforeEach,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { createHash } from "node:crypto";
import { anchorContext } from "@teak/convex/shared/highlights/anchor";
import { markdownToReaderText } from "@teak/convex/shared/highlights/readerText";
import { callApp, callV1 } from "../test/readCalls";
import {
  doc,
  OTHER_USER,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents, writeApp, writeV1 } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { insertCard, type NewCard } from "./cards/cardWrites";
import { ensureCardUsageShards } from "./cards/usage";
import { runWrite } from "./run";

// Highlights in a test vault: the rows each write leaves, the card's count,
// flag and `updatedAt` kept in step, merges, the caps and refusals, the
// outbox's analytics events and object deletions, and `/v1`'s answers,
// which find a quote in the card's article read from storage.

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

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

const insert = (fields: Partial<NewCard>) =>
  runWrite(
    world.writeStores,
    {
      env: world.env,
      global: world.writeStores.global,
      now: Date.now(),
      teakUserId: TEAK_USER,
    },
    (ctx) => {
      ensureCardUsageShards(ctx, true);
      return insertCard(
        ctx,
        {
          userId: TEAK_USER,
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
      );
    }
  );

/** The passage's offsets and context in the reader's text. */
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

/** The Core Worker, serving `body` for every stored object. */
const serveArticle = (body = ARTICLE) => {
  world.env.CORE = {
    fetch: () => Promise.resolve(new Response(body)),
  } as unknown as Fetcher;
};

describe("making highlights", () => {
  test("a highlight keeps the card's count and flag in step and moves its updatedAt", async () => {
    const id = await insert({});
    const answer = await create(id, "Water in the morning");
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      created: true,
      merged: false,
      highlight: {
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        userId: TEAK_USER,
        cardId: id,
        ...span("Water in the morning"),
        articleKey: TEXT_KEY,
        source: "reader",
        createdAt: expect.any(Number),
        updatedAt: expect.any(Number),
      },
    });
    expect(card(id)).toMatchObject({ hasHighlights: true, highlightCount: 1 });
    expect(card(id)?.updatedAt).toBeGreaterThan(1000);
    expect(events("highlight_created")).toEqual([
      { surface: "backend", merged: false, source: "reader" },
    ]);
    expect(
      (await callApp(world, "highlight/highlights:listForCard", { cardId: id }))
        .body
    ).toMatchObject([{ quote: "Water in the morning", source: "reader" }]);
  });

  test("the same passage again is one highlight, and takes a note only when it has none", async () => {
    const id = await create(await insert({}), "Mulch keeps").then(
      (answer) => answer.body.highlight.cardId
    );
    const again = await create(id, "Mulch keeps");
    expect(again.body).toMatchObject({ created: false, merged: false });
    expect(rows()).toHaveLength(1);
    expect(
      (await create(id, "Mulch keeps", { note: "  first  " })).body.highlight
        .note
    ).toBe("first");
    expect(
      (await create(id, "Mulch keeps", { note: "second" })).body.highlight.note
    ).toBe("first");
    expect(events("highlight_note_saved")).toEqual([
      { surface: "backend", cleared: false, source: "reader" },
    ]);
    expect(card(id)?.highlightCount).toBe(1);
  });

  test("overlapping highlights merge into one spanning them all, keeping the oldest note", async () => {
    const id = await insert({});
    await create(id, "Plant marigolds around", { note: "oldest" });
    await create(id, "the tomatoes. Water", { note: "newer" });
    const merged = await create(id, "around the tomatoes");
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
  });

  test("refuses another article's offsets, a long note, bad offsets, no article and a missing card", async () => {
    const id = await insert({});
    expect(
      await create(id, "Mulch", { articleKey: "users/x/other.md" })
    ).toMatchObject({
      status: 409,
      body: {
        code: "CONFLICT",
        error:
          "This card's saved article changed while you highlighted. Try again.",
      },
    });
    expect(await create(id, "Mulch", { note: "n".repeat(2001) })).toMatchObject(
      {
        status: 400,
        body: {
          code: "INVALID_INPUT",
          error: "Notes on highlights can be up to 2,000 characters",
        },
      }
    );
    expect(
      await writeApp(world, "highlight/highlights:create", {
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
    const note = await insert({ type: "text", content: "a note" });
    expect(await create(note, "Mulch")).toMatchObject({
      status: 409,
      body: {
        code: "NO_ARTICLE",
        error: "This card has no saved article to highlight",
      },
    });
    expect(
      await create("k0000000000000000000000000000zzz", "Mulch")
    ).toMatchObject({
      status: 404,
      body: { code: "NOT_FOUND", error: "Card not found" },
    });
    expect(rows()).toEqual([]);
    expect(card(id)?.hasHighlights).toBeUndefined();
  });

  test("a card holds 200 highlights; an overlapping one still merges at the cap", async () => {
    const id = await insert({ hasHighlights: true, highlightCount: 200 });
    const waiting = Array.from({ length: 199 }, (_, index) =>
      doc("highlights", {
        userId: TEAK_USER,
        cardId: id,
        quote: `imported ${index}`,
        unanchored: true,
        source: "import",
        createdAt: index,
        updatedAt: index,
      })
    );
    const anchored = doc("highlights", {
      userId: TEAK_USER,
      cardId: id,
      ...span("Plant marigolds"),
      source: "reader",
      createdAt: 500,
      updatedAt: 500,
    });
    await world.put("highlights", [...waiting, anchored]);

    expect(await create(id, "Mulch keeps")).toMatchObject({
      status: 409,
      body: {
        code: "HIGHLIGHT_LIMIT",
        error: "This card has 200 highlights, the most it can hold",
        data: { limit: 200 },
      },
    });
    const merged = await create(id, "marigolds around");
    expect(merged.body).toMatchObject({
      merged: true,
      highlight: { _id: anchored._id, quote: "Plant marigolds around" },
    });
    expect(rows()).toHaveLength(200);
    expect(card(id)?.highlightCount).toBe(200);
  });

  test("a card's first highlight drops a page from the extension no run is archiving", async () => {
    const pending = `users/${TEAK_USER}/cards/pending/page-snapshot/page.html`;
    const id = await insert({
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
    await create(id, "Mulch keeps");
    expect(card(id)?.pendingPageSnapshotKey).toBeUndefined();
    expect(card(id)?.pendingPageSnapshotAt).toBeUndefined();
    expect(
      documents(world, vault.workflowDispatches).filter(
        (row) => row.kind === "deleteObjects"
      )
    ).toMatchObject([{ keys: [pending], state: "pending" }]);
  });
});

describe("notes and removal", () => {
  test("a note is written, then cleared with null, moving the card's updatedAt", async () => {
    const id = await insert({});
    const { body } = await create(id, "Mulch keeps");
    const highlightId = body.highlight._id;
    const before = card(id)?.updatedAt;

    const noted = await updateNote(highlightId, " Remember ");
    expect(noted).toMatchObject({
      status: 200,
      body: { _id: highlightId, note: "Remember" },
    });
    expect(card(id)?.updatedAt).toBeGreaterThanOrEqual(before);
    expect((await updateNote(highlightId, "Remember")).body.note).toBe(
      "Remember"
    );
    const cleared = await updateNote(highlightId, null);
    expect(cleared.body.note).toBeUndefined();
    expect(rows()[0]?.note).toBeUndefined();
    expect(events("highlight_note_saved")).toEqual([
      { surface: "backend", cleared: false, source: "reader" },
      { surface: "backend", cleared: true, source: "reader" },
    ]);
  });

  test("removing the last highlight clears the card's flag and count", async () => {
    const id = await insert({});
    const first = (await create(id, "Mulch keeps")).body.highlight;
    const second = (await create(id, "Plant marigolds")).body.highlight;
    await writeApp(world, "highlight/highlights:remove", {
      highlightId: first._id,
    });
    expect(card(id)).toMatchObject({ hasHighlights: true, highlightCount: 1 });
    const removed = await writeApp(world, "highlight/highlights:remove", {
      highlightId: second._id,
    });
    expect(removed).toMatchObject({ status: 200, body: second });
    expect(rows()).toEqual([]);
    expect(card(id)?.hasHighlights).toBeUndefined();
    expect(card(id)?.highlightCount).toBeUndefined();
    expect(events("highlight_removed")).toHaveLength(2);
  });

  test("past 120 writes a minute the next is RATE_LIMITED, until a token refills", async () => {
    // The bucket refills two tokens a second, so the writes share one frozen
    // instant: on a slow machine 120 real writes take long enough to earn
    // tokens back, and the 121st would pass.
    const start = Date.now();
    setSystemTime(new Date(start));
    try {
      const id = await insert({});
      const highlightId = (await create(id, "Mulch keeps")).body.highlight._id;
      for (let index = 1; index < 120; index += 1) {
        expect((await updateNote(highlightId, `note ${index}`)).status).toBe(
          200
        );
      }
      const refused = await updateNote(highlightId, "one too many");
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
      // Half a second later one token is back, and only one.
      setSystemTime(new Date(start + 500));
      expect((await updateNote(highlightId, "refilled")).status).toBe(200);
      expect((await updateNote(highlightId, "too soon")).status).toBe(429);
      expect(rows()[0]?.note).toBe("refilled");
    } finally {
      setSystemTime();
    }
  });

  test("signed out is UNAUTHENTICATED; another account's highlight is NOT_FOUND", async () => {
    const id = await insert({});
    await world.put("highlights", [
      doc("highlights", {
        userId: OTHER_USER,
        cardId: id,
        quote: "theirs",
        unanchored: true,
        source: "reader",
        createdAt: 1,
        updatedAt: 1,
      }),
    ]);
    const theirs = rows()[0]?._id as string;
    expect(
      await writeApp(
        world,
        "highlight/highlights:remove",
        { highlightId: theirs },
        { teakUserId: null }
      )
    ).toMatchObject({ status: 401, body: { code: "UNAUTHENTICATED" } });
    for (const highlightId of [theirs, "not-an-id"]) {
      expect(await updateNote(highlightId, "mine")).toMatchObject({
        status: 404,
        body: { code: "NOT_FOUND", error: "Highlight not found" },
      });
    }
    expect(
      await writeApp(world, "highlight/highlights:updateNote", {
        highlightId: theirs,
      })
    ).toMatchObject({ status: 400, body: { code: "INVALID_INPUT" } });
    expect(rows()).toHaveLength(1);
  });
});

describe("/v1 highlights", () => {
  test("POST finds the quote in the saved article: 201 new, 200 again", async () => {
    serveArticle();
    const id = await insert({});
    const made = await writeV1(world, "createHighlight", {
      params: { cardId: id },
      body: { quote: "in the morning", suffix: " again", note: "summer" },
    });
    expect(made).toMatchObject({
      status: 201,
      body: {
        anchored: true,
        cardId: id,
        id: expect.any(String),
        note: "summer",
        quote: "in the morning",
        source: "api",
      },
    });
    expect(rows()[0]).toMatchObject({
      start: span("in the morning", 1).start,
      articleKey: TEXT_KEY,
    });
    expect(
      await writeV1(world, "createHighlight", {
        params: { cardId: id },
        body: { quote: "in the morning", suffix: " again" },
      })
    ).toMatchObject({ status: 200, body: { id: made.body.id } });
    expect(
      (await callV1(world, "listHighlights", { cardId: id })).body.items
    ).toEqual([made.body]);
    expect(events("highlight_created")).toEqual([
      { surface: "backend", merged: false, source: "api" },
    ]);
  });

  test("refuses bad bodies, a missing quote, an unreadable article and a card without one", async () => {
    const id = await insert({});
    const post = (body: unknown, cardId = id) =>
      writeV1(world, "createHighlight", { params: { cardId }, body });
    serveArticle();
    expect(await post([])).toMatchObject({
      status: 400,
      body: { code: "INVALID_INPUT", error: "Send a JSON object" },
    });
    expect(await post({ quote: "  " })).toMatchObject({
      status: 400,
      body: { error: "`quote` must be the text to highlight" },
    });
    expect(await post({ quote: "Mulch", note: 4 })).toMatchObject({
      status: 400,
      body: { error: "`note` must be a string" },
    });
    expect(await post({ quote: "zebras" })).toMatchObject({
      status: 422,
      body: {
        code: "QUOTE_NOT_FOUND",
        error: "The quote isn't in this card's saved article",
      },
    });
    expect(
      await post({ quote: "Mulch" }, "k0000000000000000000000000000zzz")
    ).toMatchObject({ status: 404, body: { error: "Card not found" } });
    const note = await insert({ type: "text", content: "a note" });
    expect(await post({ quote: "Mulch" }, note)).toMatchObject({
      status: 409,
      body: { code: "NO_ARTICLE" },
    });

    serveArticle("Not the article it was saved as");
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(await post({ quote: "Mulch" })).toMatchObject({
        status: 503,
        body: {
          code: "SERVICE_UNAVAILABLE",
          error: "The saved article couldn't be read. Try again.",
        },
      });
    } finally {
      warn.mockRestore();
    }
    expect(rows()).toEqual([]);
  });

  test("PATCH sets or clears a note; DELETE removes it with 204", async () => {
    serveArticle();
    const id = await insert({});
    const { body: made } = await writeV1(world, "createHighlight", {
      params: { cardId: id },
      body: { quote: "Mulch keeps" },
    });
    const patch = (body: unknown) =>
      writeV1(world, "updateHighlight", {
        params: { highlightId: made.id },
        body,
      });
    expect(await patch({ note: "shade" })).toMatchObject({
      status: 200,
      body: { id: made.id, note: "shade", source: "api" },
    });
    expect(await patch({})).toMatchObject({
      status: 400,
      body: { error: "`note` must be a string, or null to clear it" },
    });
    expect(await patch({ note: null })).toMatchObject({
      status: 200,
      body: { note: null },
    });

    const remove = () =>
      writeV1(world, "deleteHighlight", { params: { highlightId: made.id } });
    expect(await remove()).toEqual({
      status: 204,
      headers: expect.any(Headers),
      body: null,
    });
    expect(card(id)?.hasHighlights).toBeUndefined();
    expect(await remove()).toMatchObject({
      status: 404,
      body: { code: "NOT_FOUND", error: "Highlight not found" },
    });
  });
});
