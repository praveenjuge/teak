import { gzipSync } from "node:zlib";
import { Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import {
  as,
  cleanUpCard,
  eventually,
  makeAccount,
  scopedCard,
  until,
  V1,
  type V1Answer,
  withAccount,
} from "../effect";
import { seedScenario } from "../helpers/seed";
import { expect } from "../helpers/test";

// The public REST API, driven through the contract: typed calls go through
// the same `HttpApiClient` the web app, SDK and CLI use, raw ones are held
// to the contract too, and every card a test saves is deleted for good
// when it ends.

const suite = withAccount("service-api");

const json = <T = Record<string, any>>(answer: V1Answer) => answer.body as T;

/** A raw `/v1` request with a JSON body. */
const send = (
  method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT",
  path: string,
  body?: unknown
) =>
  Effect.gen(function* () {
    const v1 = yield* V1;
    return yield* v1.send(method, path, body === undefined ? {} : { body });
  });

/** `POST /v1/cards`, the card removed when the test ends. */
const createCard = (body: Record<string, unknown>) =>
  Effect.gen(function* () {
    const answer = yield* send("POST", "/v1/cards", body);
    const cardId = json<{ cardId?: string }>(answer).cardId;
    if (cardId) {
      yield* cleanUpCard(cardId);
    }
    return answer;
  });

/** The cards a bulk create saved. */
const bulkCardIds = (answer: { results: readonly unknown[] }) =>
  answer.results.map((result) => (result as { cardId?: string }).cardId ?? "");

const ids = (answer: V1Answer) =>
  json<{ items: { id: string }[] }>(answer).items.map((card) => card.id);

const search = (q: string) =>
  Effect.map(send("GET", `/v1/cards?q=${encodeURIComponent(q)}`), ids);

suite.test(
  "REST API happy paths and OpenAPI contracts",
  Effect.gen(function* () {
    const v1 = yield* V1;
    yield* v1.call("listCards", {});
    yield* v1.call("listTags", {});
    const created = yield* scopedCard({
      payload: {
        content: `api-e2e-${Date.now()}`,
        tags: ["e2e"],
        source: "e2e",
      },
    });
    const card = { params: { cardId: created.cardId } };
    yield* v1.call("getCard", card);
    yield* v1.call("setCardFavorite", {
      ...card,
      payload: { isFavorited: true },
    });
    const titled = yield* v1.call("updateCard", {
      ...card,
      payload: { metadataTitle: "  Native Mac title  " },
    });
    expect(titled).toMatchObject({ metadataTitle: "Native Mac title" });
    yield* v1.call("updateCard", {
      ...card,
      payload: { notes: "updated by prod e2e" },
    });
    expect(yield* v1.call("getCard", card)).toMatchObject({
      metadataTitle: "Native Mac title",
      notes: "updated by prod e2e",
    });
    const cleared = yield* v1.call("updateCard", {
      ...card,
      payload: { metadataTitle: null },
    });
    expect(cleared).toMatchObject({ metadataTitle: null });
    const bulk = yield* v1.call("bulkCards", {
      payload: { operation: "create", items: [{ content: "bulk prod e2e" }] },
    });
    yield* Effect.forEach(bulkCardIds(bulk), cleanUpCard);
    expect((yield* send("GET", "/v1/cards/not-a-card")).status).toBe(404);
  })
);

suite.test(
  "pins cards to the top in order, up to the cap, and archiving unpins",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const marker = `api-pins-${Date.now()}`;
    const created = yield* v1.call("bulkCards", {
      payload: {
        operation: "create",
        items: Array.from({ length: 13 }, (_, index) => ({
          content: `${marker} ${index}`,
        })),
      },
    });
    const cardIds = bulkCardIds(created);
    expect(cardIds.filter(Boolean)).toHaveLength(13);
    yield* Effect.forEach(cardIds, cleanUpCard);

    const pin = (cardId: string) =>
      send("PATCH", `/v1/cards/${cardId}/pin`, { isPinned: true });
    for (const cardId of cardIds.slice(0, 12)) {
      const pinned = yield* pin(cardId);
      expect(pinned.status).toBe(200);
      expect(json(pinned).isPinned).toBe(true);
    }
    const refused = yield* pin(cardIds[12] ?? "");
    expect(refused.status).toBe(400);
    expect(json(refused)).toMatchObject({ code: "PIN_LIMIT_REACHED" });

    const listedIds = ids(yield* send("GET", "/v1/cards?pinned=true"));
    expect(listedIds).toEqual([...cardIds.slice(0, 12)].reverse());

    const order = [...listedIds].reverse();
    const reordered = yield* v1.call("reorderPinnedCards", {
      payload: { cardIds: order },
    });
    expect(reordered.items.map((card) => card.id)).toEqual(order);
    const mismatch = yield* send("PUT", "/v1/cards/pinned/order", {
      cardIds: order.slice(1),
    });
    expect(mismatch.status).toBe(400);

    yield* v1.call("updateCard", {
      params: { cardId: order[0] ?? "" },
      payload: { isArchived: true },
    });
    const remaining = yield* search("is:pinned");
    expect(remaining).toHaveLength(11);
    expect(remaining).not.toContain(order[0]);
  })
);

suite.test(
  "saving a URL as content creates a link card, not a text card",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const bookUrl =
      "https://www.goodreads.com/book/show/2767052-the-hunger-games";
    const created = yield* scopedCard({
      payload: { content: bookUrl, tags: ["e2e"], source: "e2e" },
    });
    expect(created.card?.type).toBe("link");
    expect(created.card?.url).toBe(bookUrl);
    const fetched = yield* v1.call("getCard", {
      params: { cardId: created.cardId },
    });
    expect(fetched.type).toBe("link");
    expect(fetched.url).toBe(bookUrl);
  })
);

suite.test(
  "a link is marked done and found with is:done; a note can't be",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const url = `https://example.com/done-${Date.now()}`;
    const { cardId } = yield* scopedCard({
      payload: { content: url, source: "e2e" },
    });
    const card = { params: { cardId } };

    const marked = yield* v1.call("markCardDone", card);
    expect(marked.completedAt).toEqual(expect.any(Number));
    const again = yield* v1.call("markCardDone", card);
    expect(again.completedAt).toBe(marked.completedAt);

    expect(yield* search("is:done")).toContain(cardId);
    expect(yield* search("(is:done OR tag:no-such-tag) -type:image")).toContain(
      cardId
    );
    expect(yield* search("type:link -is:done")).not.toContain(cardId);

    const cleared = yield* v1.call("unmarkCardDone", card);
    expect(cleared.completedAt).toBeNull();
    yield* v1.call("unmarkCardDone", card);

    const note = yield* scopedCard({
      payload: { content: `done note ${Date.now()}` },
    });
    const refused = yield* send("POST", `/v1/cards/${note.cardId}/done`);
    expect(refused.status).toBe(400);
    expect(json(refused)).toMatchObject({ code: "TYPE_MISMATCH" });
  })
);

suite.test(
  "Save PDF refuses a card that isn't an arXiv paper, and another account's card",
  Effect.gen(function* () {
    const note = yield* scopedCard({
      payload: { content: `save pdf note ${Date.now()}` },
    });
    const refused = yield* send("POST", `/v1/cards/${note.cardId}/save-pdf`);
    expect(refused.status).toBe(400);
    expect(json(refused)).toMatchObject({ code: "INVALID_INPUT" });

    const missing = yield* send("POST", "/v1/cards/not-a-card/save-pdf");
    expect(missing.status).toBe(404);

    const other = yield* makeAccount("service-api-other");
    const strangers = yield* send(
      "POST",
      `/v1/cards/${note.cardId}/save-pdf`
    ).pipe(as(other.apiKey));
    expect(strangers.status).toBe(404);
    expect(json(strangers)).toMatchObject({ code: "NOT_FOUND" });
  })
);

suite.test(
  "REST text cards preserve raw Markdown and enforce the UTF-8 limit",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const marker = `api-markdown-${Date.now()}`;
    const original = `﻿  # ${marker}\r\n\r\n- [ ] task  \r\nhttps://example.com  `;
    const created = yield* scopedCard({
      payload: {
        cardType: "text",
        content: original,
        tags: ["e2e", "markdown"],
      },
    });
    expect(created.card).toMatchObject({ content: original, type: "text" });

    const updated = `  ---\r\ntitle: ${marker}\r\n---\r\n\r\n| A | B |\r\n| - | - |\r\n`;
    const patched = yield* v1.call("updateCard", {
      params: { cardId: created.cardId },
      payload: { content: updated },
    });
    expect(patched).toMatchObject({ content: updated, type: "text" });

    const listed = yield* send(
      "GET",
      `/v1/cards?include=content&q=${encodeURIComponent(marker)}`
    );
    expect(json(listed).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ content: updated, type: "text" }),
      ])
    );

    const exact = yield* createCard({
      cardType: "text",
      content: "a".repeat(512 * 1024),
    });
    expect(exact.status).toBe(200);
    expect(json(exact).cardId).toBeTruthy();

    const oversized = yield* createCard({
      cardType: "text",
      content: `${"a".repeat(512 * 1024)}b`,
    });
    expect(oversized.status).toBe(400);
    expect(json(oversized)).toMatchObject({ code: "CONTENT_TOO_LARGE" });
  })
);

suite.test(
  "saving a color as content creates a palette card, not a text card",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const { cardId } = yield* scopedCard({
      payload: { content: "#2050D0", tags: ["e2e"], source: "e2e" },
    });
    yield* until(
      "the color card's type",
      v1.call("getCard", { params: { cardId } }),
      (card) => card.type === "palette",
      { timeout: "30 seconds", maxInterval: "2 seconds" }
    );
  })
);

suite.test(
  "a card's links and backlinks are on the card, not on lists",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const stamp = Date.now();
    const target = yield* scopedCard({
      payload: { content: `api-link-target-${stamp}` },
    });
    const note = yield* scopedCard({
      payload: { content: `See [[Target|teak:${target.cardId}]] ${stamp}` },
    });

    yield* eventually(
      "the note's link and the target's backlink",
      Effect.gen(function* () {
        const linking = yield* v1.call("getCard", {
          params: { cardId: note.cardId },
        });
        expect(linking.links).toEqual([
          {
            id: target.cardId,
            missing: false,
            title: `api-link-target-${stamp}`,
            type: "text",
          },
        ]);
        const linked = yield* v1.call("getCard", {
          params: { cardId: target.cardId },
        });
        expect(linked.backlinks?.map((card) => card.id)).toEqual([note.cardId]);
      }),
      { timeout: "30 seconds" }
    );
    const listed = yield* send("GET", "/v1/cards?limit=5");
    for (const item of json(listed).items) {
      expect(item).not.toHaveProperty("links");
      expect(item).not.toHaveProperty("backlinks");
    }
  })
);

/** PUTs `body` to a signed upload URL (the local Core Worker's). */
const putSigned = (url: string, body: Uint8Array, contentType: string) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const put = yield* http.execute(
      HttpClientRequest.put(url).pipe(
        HttpClientRequest.bodyUint8Array(body, contentType)
      )
    );
    expect(put.status).toBe(200);
  }).pipe(Effect.orDie);

suite.test(
  "a page snapshot becomes the link's saved copy",
  { timeout: 300_000 },
  Effect.gen(function* () {
    const v1 = yield* V1;
    const marker = `page-snapshot-${Date.now()}`;
    const page = gzipSync(
      `<!doctype html><html><head><title>${marker}</title><script>alert(1)</script></head><body><h1>As the browser showed it</h1><p>${marker}</p></body></html>`
    );
    const upload = yield* v1.call("createPageSnapshotUpload", {
      payload: { bytes: page.byteLength },
    });
    yield* putSigned(upload.uploadUrl, page, "application/gzip");

    const { cardId } = yield* scopedCard({
      payload: {
        pageSnapshotKey: upload.fileKey,
        url: `https://example.com/${marker}`,
      },
    });
    yield* until(
      "the page snapshot as the saved copy",
      v1.call("getCard", { params: { cardId } }),
      (card) => card.archive?.kind === "full" && (card.archive.bytes ?? 0) > 0,
      { timeout: "240 seconds", maxInterval: "5 seconds" }
    );

    const tooLarge = yield* send("POST", "/v1/page-snapshots/upload", {
      bytes: 20 * 1024 * 1024 + 1,
    });
    expect(tooLarge.status).toBe(413);
    expect(json(tooLarge)).toMatchObject({ code: "PAGE_SNAPSHOT_TOO_LARGE" });
  })
);

/** A new account seeded with the reader pack, and its card at `urlPrefix`. */
const readerCard = (label: string, urlPrefix: string, minWords: number) =>
  Effect.gen(function* () {
    const v1 = yield* V1;
    const account = yield* makeAccount(label);
    yield* Effect.promise(() => seedScenario(account.email, "reader-mix"));
    const card = yield* eventually(
      `the seeded ${urlPrefix} card`,
      Effect.gen(function* () {
        const { items } = yield* v1.call("listCards", {
          query: {
            q: "#scenario-reader",
            include: "content,metadata",
            limit: 50,
          },
        });
        const found = items.find((item) => item.url?.startsWith(urlPrefix));
        expect(found?.article?.wordCount).toBeGreaterThan(minWords);
        return found as NonNullable<typeof found>;
      }).pipe(as(account.apiKey)),
      { timeout: "60 seconds" }
    );
    return { account, cardId: card.id };
  });

suite.test(
  "reads a link's article as Markdown only when asked for it",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const { account, cardId } = yield* readerCard(
      "api-reader",
      "https://example.com/reader/long-form",
      2500
    );
    yield* Effect.gen(function* () {
      const article = yield* v1.call("getCardContent", {
        params: { cardId },
        query: { kind: "article" },
      });
      expect(article).toMatchObject({ kind: "article", truncated: false });
      expect(article.text).toContain("## Planting calendar");
      expect(article.text).toMatch(
        /!\[[^\]]*\]\(https?:\/\/\S+article-image\S+/u
      );
      expect(article.text).not.toContain("teak-image:");

      // Without kind, a link's article is the answer.
      const plain = yield* v1.call("getCardContent", { params: { cardId } });
      expect(plain).toMatchObject({ kind: "article" });
      const video = yield* send(
        "GET",
        `/v1/cards/${cardId}/content?kind=video`
      );
      expect(video.status).toBe(400);
    }).pipe(as(account.apiKey));
  })
);

suite.test(
  "highlights a passage of a link's article by its quote, and lists it",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const { account, cardId } = yield* readerCard(
      "api-highlights",
      "https://example.com/reader/research",
      0
    );
    yield* Effect.gen(function* () {
      const path = `/v1/cards/${cardId}/highlights`;
      const created = yield* send("POST", path, {
        quote: "kept 31%  more moisture\nin July",
        note: "Worth trying",
      });
      expect(created.status).toBe(201);
      const highlight = json(created);
      expect(highlight).toMatchObject({
        anchored: true,
        cardId,
        note: "Worth trying",
        quote: "kept 31% more moisture in July",
        source: "api",
      });

      const list = yield* v1.call("listHighlights", { params: { cardId } });
      expect(list.items.map((item) => item.id)).toEqual([highlight.id]);
      const card = yield* v1.call("getCard", { params: { cardId } });
      expect(card.highlightCount).toBe(1);

      const missing = yield* send("POST", path, {
        quote: "a passage this abstract never had",
      });
      expect(missing.status).toBe(422);
      expect(json(missing)).toMatchObject({ code: "QUOTE_NOT_FOUND" });

      const noted = yield* v1.call("updateHighlight", {
        params: { highlightId: highlight.id },
        payload: { note: null },
      });
      expect(noted).toMatchObject({ note: null });
      const removed = yield* send("DELETE", `/v1/highlights/${highlight.id}`);
      expect(removed.status).toBe(204);
    }).pipe(as(account.apiKey));
  })
);

suite.test(
  "a file's signed link serves byte ranges and answers 304 to its ETag",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const http = yield* HttpClient.HttpClient;
    const text = `range-e2e-${Date.now()}-0123456789abcdefghijklmnopqrstuvwxyz`;
    const bytes = new TextEncoder().encode(text);
    const file = {
      fileName: "range-e2e.ts",
      fileSize: bytes.byteLength,
      mimeType: "text/typescript",
    };
    const upload = yield* v1.call("createUpload", { payload: file });
    yield* putSigned(upload.uploadUrl, bytes, file.mimeType);
    const { cardId } = yield* scopedCard({
      payload: { fileKey: upload.fileKey, ...file },
    });
    const card = yield* v1.call("getCard", { params: { cardId } });
    const fileUrl = card.fileUrl ?? "";
    expect(fileUrl).toBeTruthy();

    const read = (headers: Record<string, string>, method = "GET" as const) =>
      http
        .execute(
          HttpClientRequest.make(method)(fileUrl).pipe(
            HttpClientRequest.setHeaders(headers)
          )
        )
        .pipe(Effect.orDie);
    const textOf = (response: { text: Effect.Effect<string, unknown> }) =>
      Effect.orDie(response.text);

    const size = bytes.byteLength;
    const expectRanges = Effect.forEach(
      [
        ["bytes=4-11", 4, 11],
        ["bytes=10-", 10, size - 1],
        ["bytes=-5", size - 5, size - 1],
        [`bytes=0-${size + 100}`, 0, size - 1],
      ] as const,
      ([range, start, end]) =>
        Effect.gen(function* () {
          const partial = yield* read({ range });
          expect(partial.status).toBe(206);
          expect(partial.headers["content-range"]).toBe(
            `bytes ${start}-${end}/${size}`
          );
          expect(yield* textOf(partial)).toBe(text.slice(start, end + 1));
        }),
      { discard: true }
    );
    const expectNotModified = (etag: string) =>
      Effect.gen(function* () {
        const notModified = yield* read({ "if-none-match": etag });
        expect(notModified.status).toBe(304);
        expect(notModified.headers.etag).toBe(etag);
      });

    // A HEAD leaves the edge cache empty, so the first reads go to R2.
    const head = yield* http
      .execute(HttpClientRequest.head(fileUrl))
      .pipe(Effect.orDie);
    expect(head.status).toBe(200);
    expect(head.headers["accept-ranges"]).toBe("bytes");
    expect(head.headers["content-length"]).toBe(String(size));
    const etag = head.headers.etag ?? "";
    expect(etag).toMatch(/^"/);
    yield* expectNotModified(etag);
    yield* expectRanges;

    // A full read fills the edge cache; the same answers come from it.
    const full = yield* read({});
    expect(full.status).toBe(200);
    expect(full.headers.etag).toBe(etag);
    expect(yield* textOf(full)).toBe(text);
    yield* expectRanges;
    yield* expectNotModified(etag);
    const changed = yield* read({ "if-none-match": '"not-this-one"' });
    expect(changed.status).toBe(200);
    expect(yield* textOf(changed)).toBe(text);
  })
);
