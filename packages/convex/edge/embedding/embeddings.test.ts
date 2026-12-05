import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { patchCard } from "../../card/cardWrites";
import { documentTextKey } from "../../card/documentText";
import { onCardChanged } from "../../card/onCardChanged";
import { storeCardTranscript } from "../../card/textContents";
import { newBackend } from "../helpers.testUtils";

const USER = "teak_embed_owner";

interface WorkerCall {
  op: string;
  params: Record<string, any>;
}

const stubWorker = ({
  fail = [],
  failCode = "INTERNAL",
  failNext = {},
  matches = [],
  onCall,
}: {
  fail?: string[];
  failCode?: "INTERNAL" | "RATE_LIMITED";
  failNext?: Record<string, number>;
  matches?: { id: string; score: number }[];
  onCall?: (call: WorkerCall) => Promise<void> | void;
} = {}) => {
  const calls: WorkerCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== "https://files.test") {
        throw new Error(`unexpected_fetch:${url}`);
      }
      const body = JSON.parse(String(init?.body)) as WorkerCall;
      calls.push({ op: body.op, params: body.params });
      await onCall?.(body);
      const failOnce = (failNext[body.op] ?? 0) > 0;
      if (failOnce) {
        failNext[body.op] = (failNext[body.op] ?? 0) - 1;
      }
      if (failOnce || fail.includes(body.op)) {
        return Response.json(
          {
            ok: false,
            error: {
              code: failCode,
              message: "boom",
              requestId: "r",
              retryable: true,
            },
          },
          { status: failCode === "RATE_LIMITED" ? 429 : 500 }
        );
      }
      const answers: Record<string, unknown> = {
        "embed-upsert": {
          mutationId: "m",
          upserted: body.params.items?.length,
        },
        "vector-query": { matches },
      };
      const data = answers[body.op] ?? { mutationId: "m" };
      return Response.json({ ok: true, version: 1, requestId: "r", data });
    })
  );
  return calls;
};

const setup = () => {
  const t = newBackend();
  return t;
};

type T = ReturnType<typeof setup>;

const createCard = (t: T, content: string) =>
  t.run(async (ctx) => {
    const cardId = await ctx.db.insert("cards", {
      content,
      createdAt: Date.now(),
      savedAt: Date.now(),
      type: "text",
      updatedAt: Date.now(),
      userId: USER,
    });
    await onCardChanged(ctx, cardId, USER);
    return cardId;
  });

const editCard = (t: T, cardId: Id<"cards">, value: Partial<Doc<"cards">>) =>
  t.run(async (ctx) => {
    const previous = await ctx.db.get("cards", cardId);
    await ctx.db.patch("cards", cardId, { ...value, updatedAt: Date.now() });
    await onCardChanged(ctx, cardId, USER, previous ?? undefined);
  });

const deleteCard = (t: T, cardId: Id<"cards">) =>
  t.run(async (ctx) => {
    const previous = await ctx.db.get("cards", cardId);
    await ctx.db.delete("cards", cardId);
    await onCardChanged(ctx, cardId, USER, previous ?? undefined);
  });

const rowOf = (t: T, cardId: Id<"cards">) =>
  t.run((ctx) =>
    ctx.db
      .query("cardEmbeddings")
      .withIndex("by_cardId", (q) => q.eq("cardId", cardId))
      .unique()
  );

const runScheduled = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

const upserts = (calls: WorkerCall[]) =>
  calls.filter((call) => call.op === "embed-upsert");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FILES_BASE", "https://files.test");
  vi.stubEnv("FILES_SIGNING_SECRET", "embedding-test-secret");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("embedding cards", () => {
  test("embeds a new card once, in its owner's namespace on the current shard", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "Teak is a tropical hardwood");
    expect(upserts(calls)).toEqual([]);

    await runScheduled(t);

    expect(upserts(calls)).toEqual([
      {
        op: "embed-upsert",
        params: {
          items: [
            { id: cardId, text: "Teak is a tropical hardwood", type: "text" },
          ],
          namespace: USER,
          shard: 0,
        },
      },
    ]);
    const row = await rowOf(t, cardId);
    expect(row).toMatchObject({
      embeddedAt: expect.any(Number),
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      namespace: USER,
      shard: 0,
    });
    expect(row).not.toHaveProperty("dueAt");
  });

  test("a burst of saves is written in batches of 32, each card once", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardIds: Id<"cards">[] = [];
    for (let i = 0; i < 40; i += 1) {
      cardIds.push(await createCard(t, `saved in a burst ${i}`));
    }

    await runScheduled(t);

    expect(
      upserts(calls)
        .map((call) => call.params.items.length)
        .sort((a, b) => a - b)
    ).toEqual([8, 32]);
    const written = upserts(calls).flatMap((call) =>
      call.params.items.map((item: { id: string }) => item.id)
    );
    expect(written.sort()).toEqual([...cardIds].sort());
    for (const cardId of cardIds) {
      expect(await rowOf(t, cardId)).toMatchObject({
        hash: expect.any(String),
      });
      expect(await rowOf(t, cardId)).not.toHaveProperty("leaseUntil");
    }
  });

  test("a job claims at most 64 cards and leaves the rest to the next job", async () => {
    const calls = stubWorker();
    const t = setup();
    for (let i = 0; i < 70; i += 1) {
      await createCard(t, `big burst ${i}`);
    }

    await runScheduled(t);

    expect(
      upserts(calls)
        .map((call) => call.params.items.length)
        .sort((a, b) => a - b)
    ).toEqual([6, 32, 32]);
  });

  test("a rate-limited write backs off and retries its cards together, without a failure warning", async () => {
    const calls = stubWorker({
      failCode: "RATE_LIMITED",
      failNext: { "embed-upsert": 1 },
    });
    const warn = vi.spyOn(console, "warn");
    const t = setup();
    const first = await createCard(t, "first in the burst");
    const second = await createCard(t, "second in the burst");

    await runScheduled(t);

    expect(upserts(calls).map((call) => call.params.items.length)).toEqual([
      2, 2,
    ]);
    for (const cardId of [first, second]) {
      expect(await rowOf(t, cardId)).toMatchObject({
        hash: expect.any(String),
      });
    }
    expect(warn).not.toHaveBeenCalledWith(
      "[embedding] card embed failed",
      expect.anything()
    );
  });

  test("a burst of edits is embedded once, with the last text", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "first");
    vi.advanceTimersByTime(10_000);
    await editCard(t, cardId, { content: "second" });
    vi.advanceTimersByTime(10_000);
    await editCard(t, cardId, { content: "third" });

    await runScheduled(t);

    expect(upserts(calls).map((call) => call.params.items)).toEqual([
      [{ id: cardId, text: "third", type: "text" }],
    ]);
  });

  test("an edit that leaves the text unchanged makes no Workers AI call", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "same words");
    await runScheduled(t);
    expect(upserts(calls)).toHaveLength(1);

    await editCard(t, cardId, { isFavorited: true });
    await t.run(async (ctx) => {
      const { markCardForEmbedding } = await import("../../embedding/state");
      await markCardForEmbedding(ctx, cardId, USER);
    });
    await runScheduled(t);

    expect(upserts(calls)).toHaveLength(1);
    const row = await rowOf(t, cardId);
    expect(row).not.toBeNull();
    expect(row).not.toHaveProperty("dueAt");
  });

  test("a card whose type changes is embedded again, with its new type", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "https://example.com/photo.jpg");
    await runScheduled(t);

    await editCard(t, cardId, { type: "image" });
    await runScheduled(t);

    expect(upserts(calls).map((call) => call.params.items)).toEqual([
      [{ id: cardId, text: "https://example.com/photo.jpg", type: "text" }],
      [{ id: cardId, text: "https://example.com/photo.jpg", type: "image" }],
    ]);
  });

  test("text read from an image embeds a card that had none, and new text re-embeds it", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "");
    await editCard(t, cardId, { type: "image" });
    await runScheduled(t);
    expect(upserts(calls)).toEqual([]);

    await editCard(t, cardId, { aiOcrText: "Invoice 4411\nTotal due" });
    await runScheduled(t);
    await editCard(t, cardId, { aiOcrText: "Invoice 4412\nTotal due" });
    await runScheduled(t);

    expect(upserts(calls).map((call) => call.params.items)).toEqual([
      [{ id: cardId, text: "Invoice 4411\nTotal due", type: "image" }],
      [{ id: cardId, text: "Invoice 4412\nTotal due", type: "image" }],
    ]);
  });

  test("a change to text only the embedding reads, such as a style, re-embeds the card", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "Poster");
    await runScheduled(t);

    await t.run((ctx) => patchCard(ctx, cardId, { visualStyles: ["minimal"] }));
    await runScheduled(t);

    expect(upserts(calls).map((call) => call.params.items)).toEqual([
      [{ id: cardId, text: "Poster", type: "text" }],
      [{ id: cardId, text: "Style: minimal\nPoster", type: "text" }],
    ]);
  });

  test("re-extracted document text re-embeds the card", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("cards", {
        content: "",
        createdAt: Date.now(),
        savedAt: Date.now(),
        fileKey: `users/${USER}/cards/c/file/report.pdf`,
        type: "document",
        updatedAt: Date.now(),
        userId: USER,
      });
      await onCardChanged(ctx, id, USER);
      return id;
    });
    const saveText = async (text: string, fill: string) => {
      const card = await t.run((ctx) => ctx.db.get("cards", cardId));
      if (!card) {
        throw new Error("missing card");
      }
      await t.mutation(internal.card.documentText.saveDocumentText, {
        cardId,
        key: documentTextKey(card, fill.repeat(64)),
        text,
        charCount: text.length,
        truncated: false,
      });
      await runScheduled(t);
    };

    await saveText("First draft", "a");
    await saveText("Final report", "b");

    expect(upserts(calls).map((call) => call.params.items)).toEqual([
      [{ id: cardId, text: "First draft", type: "document" }],
      [{ id: cardId, text: "Final report", type: "document" }],
    ]);
  });

  test("a failing Worker is retried with backoff, then left for the backfill", async () => {
    const calls = stubWorker({ fail: ["embed-upsert"] });
    const t = setup();
    const cardId = await createCard(t, "never lands");

    await runScheduled(t);

    expect(upserts(calls)).toHaveLength(5);
    const row = await rowOf(t, cardId);
    expect(row).toMatchObject({
      attempts: 5,
      lastError: expect.stringContaining("files_worker_error"),
    });
    expect(row).not.toHaveProperty("dueAt");
    expect(row).not.toHaveProperty("hash");
  });

  test("a card cleared of all text has its vector deleted", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "soon gone");
    await runScheduled(t);

    await editCard(t, cardId, { content: "" });
    await runScheduled(t);

    expect(calls.filter((call) => call.op === "vector-delete")).toEqual([
      { op: "vector-delete", params: { ids: [cardId], shard: 0 } },
    ]);
    expect(upserts(calls)).toHaveLength(1);
    const row = await rowOf(t, cardId);
    expect(row).not.toBeNull();
    expect(row).not.toHaveProperty("embeddedAt");
    expect(row).not.toHaveProperty("hash");
  });

  test("dev cards use the deployment's dev/ namespace in the shared index", async () => {
    vi.stubEnv("R2_KEY_PREFIX", "dev/");
    const calls = stubWorker();
    const t = setup();
    await createCard(t, "from the dev deployment");
    await runScheduled(t);
    expect(upserts(calls)[0]?.params.namespace).toBe(`dev/${USER}`);
  });

  test("without a Core Worker nothing is recorded or scheduled", async () => {
    vi.stubEnv("FILES_BASE", "");
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "local stack");
    await runScheduled(t);
    expect(calls).toEqual([]);
    expect(await rowOf(t, cardId)).toBeNull();
  });
});

describe("deleting vectors", () => {
  test("a deleted card's vector is deleted, then its row", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "to delete");
    await runScheduled(t);

    await deleteCard(t, cardId);
    expect(await rowOf(t, cardId)).toMatchObject({
      pendingVectorDeleteAt: expect.any(Number),
    });
    await runScheduled(t);

    expect(calls.filter((call) => call.op === "vector-delete")).toEqual([
      { op: "vector-delete", params: { ids: [cardId], shard: 0 } },
    ]);
    expect(await rowOf(t, cardId)).toBeNull();
  });

  test("a delete that keeps failing leaves the tombstone in place", async () => {
    const calls = stubWorker({ fail: ["vector-delete"] });
    const t = setup();
    const cardId = await createCard(t, "stubborn");
    await runScheduled(t);

    await deleteCard(t, cardId);
    await runScheduled(t);

    expect(calls.filter((call) => call.op === "vector-delete")).toHaveLength(5);
    expect(await rowOf(t, cardId)).toMatchObject({
      pendingVectorDeleteAt: expect.any(Number),
    });
  });

  test("a card deleted before its first embed leaves no row and no call", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "short-lived");
    await deleteCard(t, cardId);
    await runScheduled(t);
    expect(calls).toEqual([]);
    expect(await rowOf(t, cardId)).toBeNull();
  });

  test("a card deleted while its embed was in flight has the new vector deleted", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "racing");
    const row = await rowOf(t, cardId);
    await t.run(async (ctx) => {
      await ctx.db.delete("cardEmbeddings", row!._id);
      await ctx.db.delete("cards", cardId);
    });

    expect(
      await t.mutation(internal.embedding.state.recordEmbedded, {
        cardId,
        expectedDueAt: row!.dueAt,
        hash: "a".repeat(64),
        namespace: USER,
        shard: 0,
      })
    ).toBe("card_gone");
    await runScheduled(t);

    expect(calls.filter((call) => call.op === "vector-delete")).toEqual([
      { op: "vector-delete", params: { ids: [cardId], shard: 0 } },
    ]);
  });
});

describe("stale writes", () => {
  test("an older job never marks a newer edit done", async () => {
    stubWorker();
    const t = setup();
    const cardId = await createCard(t, "first");
    const before = await rowOf(t, cardId);
    vi.advanceTimersByTime(5000);
    await editCard(t, cardId, { content: "second" });

    expect(
      await t.mutation(internal.embedding.state.recordEmbedded, {
        cardId,
        expectedDueAt: before!.dueAt,
        hash: "b".repeat(64),
        namespace: USER,
        shard: 0,
      })
    ).toBe("stale");
    const row = await rowOf(t, cardId);
    expect(row).toMatchObject({
      dueAt: expect.any(Number),
    });
    expect(row).not.toHaveProperty("hash");
  });

  test("a job overtaken by a newer completed one re-embeds the current text", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "current text");
    const pending = await rowOf(t, cardId);
    await runScheduled(t);
    expect(upserts(calls)).toHaveLength(1);

    expect(
      await t.mutation(internal.embedding.state.recordEmbedded, {
        cardId,
        expectedDueAt: (pending!.dueAt ?? 0) - 1,
        hash: "c".repeat(64),
        namespace: USER,
        shard: 0,
      })
    ).toBe("stale");
    await runScheduled(t);

    expect(upserts(calls).map((call) => call.params.items)).toEqual([
      [{ id: cardId, text: "current text", type: "text" }],
      [{ id: cardId, text: "current text", type: "text" }],
    ]);
  });

  test("an edit made while an embed is in flight is embedded after it", async () => {
    let edited = false;
    const t = setup();
    const calls = stubWorker({
      onCall: async (call) => {
        if (call.op === "embed-upsert" && !edited) {
          edited = true;
          await editCard(t, call.params.items[0].id, { content: "second" });
        }
      },
    });
    const cardId = await createCard(t, "first");

    await runScheduled(t);

    expect(upserts(calls).map((call) => call.params.items)).toEqual([
      [{ id: cardId, text: "first", type: "text" }],
      [{ id: cardId, text: "second", type: "text" }],
    ]);
    expect(await rowOf(t, cardId)).not.toHaveProperty("dueAt");
  });

  test("text reverted while an embed is in flight is embedded again", async () => {
    let reverted = false;
    const t = setup();
    const calls = stubWorker({
      onCall: async (call) => {
        if (
          call.op === "embed-upsert" &&
          call.params.items[0].text === "B" &&
          !reverted
        ) {
          reverted = true;
          await editCard(t, call.params.items[0].id, { content: "A" });
        }
      },
    });
    const cardId = await createCard(t, "A");
    await runScheduled(t);
    await editCard(t, cardId, { content: "B" });

    await runScheduled(t);

    expect(upserts(calls).map((call) => call.params.items[0].text)).toEqual([
      "A",
      "B",
      "A",
    ]);
  });

  test("a failed re-embed of an overtaken card is retried, not skipped", async () => {
    const t = setup();
    const calls = stubWorker();
    const cardId = await createCard(t, "current text");
    const pending = await rowOf(t, cardId);
    await runScheduled(t);

    const retried = stubWorker({ failNext: { "embed-upsert": 1 } });
    await t.mutation(internal.embedding.state.recordEmbedded, {
      cardId,
      expectedDueAt: (pending!.dueAt ?? 0) - 1,
      hash: "c".repeat(64),
      namespace: USER,
      shard: 0,
    });
    await runScheduled(t);

    expect(upserts(calls)).toHaveLength(1);
    expect(upserts(retried).map((call) => call.params.items)).toEqual([
      [{ id: cardId, text: "current text", type: "text" }],
      [{ id: cardId, text: "current text", type: "text" }],
    ]);
    expect(await rowOf(t, cardId)).toMatchObject({
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });
});

const insertOldCard = (
  t: T,
  content: string,
  row?: Partial<Doc<"cardEmbeddings">>
) =>
  t.run(async (ctx) => {
    const cardId = await ctx.db.insert("cards", {
      content,
      createdAt: Date.now(),
      savedAt: Date.now(),
      type: "text",
      updatedAt: Date.now(),
      userId: USER,
    });
    if (row) {
      await ctx.db.insert("cardEmbeddings", { cardId, userId: USER, ...row });
    }
    return cardId;
  });

const backfill = (t: T, args: Parameters<typeof t.mutation>[1] = {}) =>
  t.mutation(internal.embedding.backfill.backfillEmbeddings, args);

const seedLedgerStates = async (t: T) => {
  const embedded = await createCard(t, "already embedded");
  await runScheduled(t);
  const now = Date.now();
  return {
    embedded,
    missing: await insertOldCard(t, "saved before embeddings"),
    noText: await insertOldCard(t, ""),
    failed: await insertOldCard(t, "ran out of retries", {
      attempts: 5,
      lastError: "files_worker_error:INTERNAL:500:r",
    }),
    pending: await insertOldCard(t, "waiting for its embed", { dueAt: now }),
    lost: await insertOldCard(t, "its job was lost", {
      dueAt: now - 2 * 60 * 60 * 1000,
    }),
  };
};

describe("backfill", () => {
  test("a dry run counts every state and writes nothing", async () => {
    const calls = stubWorker();
    const t = setup();
    const cards = await seedLedgerStates(t);

    const result = await backfill(t);
    await runScheduled(t);

    expect(result).toMatchObject({
      dryRun: true,
      isDone: true,
      totals: {
        examined: 6,
        noText: 1,
        embedded: 1,
        pending: 1,
        missing: 2,
        failed: 1,
        queued: 3,
        invalidNamespace: 0,
        skippedDeletingAccounts: 0,
      },
    });
    expect(upserts(calls)).toHaveLength(1);
    expect(await rowOf(t, cards.missing)).toBeNull();
  });

  test("a real run embeds the cards without vectors, in one write", async () => {
    const calls = stubWorker();
    const t = setup();
    const cards = await seedLedgerStates(t);

    await backfill(t, { dryRun: false });
    await runScheduled(t);

    const writes = upserts(calls).slice(1);
    expect(writes).toHaveLength(1);
    expect(
      writes[0]?.params.items.map((item: { text: string }) => item.text).sort()
    ).toEqual([
      "its job was lost",
      "ran out of retries",
      "saved before embeddings",
      "waiting for its embed",
    ]);
    for (const cardId of [cards.missing, cards.failed, cards.lost]) {
      const row = await rowOf(t, cardId);
      expect(row).toMatchObject({ hash: expect.any(String) });
      expect(row).not.toHaveProperty("lastError");
    }
  });

  test("a card whose only text is its transcript is embedded with it", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await insertOldCard(t, "");
    await t.run(async (ctx) => {
      const card = await ctx.db.get(cardId);
      if (card) {
        await ctx.db.patch(
          cardId,
          await storeCardTranscript(ctx, card, "the heron waded out at dusk")
        );
      }
    });

    const result = await backfill(t, { dryRun: false });
    await runScheduled(t);

    expect(result.totals).toMatchObject({ noText: 0, missing: 1 });
    expect(
      upserts(calls).flatMap((call) =>
        call.params.items.map((item: { text: string }) => item.text)
      )
    ).toEqual([expect.stringContaining("the heron waded out at dusk")]);
  });

  test("a big page goes out in jobs of 16, about 300 cards a minute", async () => {
    const calls = stubWorker();
    const t = setup();
    for (let i = 0; i < 20; i += 1) {
      await insertOldCard(t, `old card ${i}`);
    }

    await backfill(t, { dryRun: false });
    const starts = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect())
        .filter(
          (job) => job.name.includes("embedDue") && job.state.kind === "pending"
        )
        .map((job) => job.scheduledTime)
        .sort((a, b) => a - b)
    );
    expect(starts.slice(1).map((time, i) => time - (starts[i] ?? 0))).toEqual([
      3200,
    ]);
    for (const start of starts) {
      vi.advanceTimersByTime(Math.max(0, start - Date.now()));
      await t.finishInProgressScheduledFunctions();
    }

    expect(
      upserts(calls)
        .map((call) => call.params.items.length)
        .sort((a, b) => a - b)
    ).toEqual([4, 16]);
  });

  test("a failed write retries its cards together", async () => {
    const calls = stubWorker({ failNext: { "embed-upsert": 1 } });
    const t = setup();
    const first = await insertOldCard(t, "first");
    const second = await insertOldCard(t, "second");

    await backfill(t, { dryRun: false });
    await runScheduled(t);

    expect(upserts(calls).map((call) => call.params.items.length)).toEqual([
      2, 2,
    ]);
    for (const cardId of [first, second]) {
      expect(await rowOf(t, cardId)).toMatchObject({
        hash: expect.any(String),
      });
    }
  });

  test("an edit whose re-embed ran out of retries is reported and queued again", async () => {
    stubWorker();
    const t = setup();
    const cardId = await createCard(t, "first text");
    await runScheduled(t);
    stubWorker({ fail: ["embed-upsert"] });
    await editCard(t, cardId, { content: "edited text" });
    await runScheduled(t);
    expect(await rowOf(t, cardId)).toMatchObject({
      hash: expect.any(String),
      lastError: expect.any(String),
    });

    expect(
      await t.action(internal.embedding.sweep.sweepVectorLedger, {})
    ).toMatchObject({ failedEmbeds: 1 });
    const calls = stubWorker();
    const result = await backfill(t, { dryRun: false });
    await runScheduled(t);

    expect(result.totals).toMatchObject({ embedded: 0, failed: 1, queued: 1 });
    expect(upserts(calls).map((call) => call.params.items[0].text)).toEqual([
      "edited text",
    ]);
  });

  test("reembed queues embedded cards, and unchanged text costs no AI call", async () => {
    const calls = stubWorker();
    const t = setup();
    await createCard(t, "already embedded");
    await runScheduled(t);

    const result = await backfill(t, { dryRun: false, reembed: true });
    await runScheduled(t);

    expect(result.totals).toMatchObject({ embedded: 1, queued: 1 });
    expect(upserts(calls)).toHaveLength(1);
  });

  test("force writes every vector again, though nothing changed", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await createCard(t, "already embedded");
    await runScheduled(t);

    const result = await backfill(t, { dryRun: false, force: true });
    await runScheduled(t);

    expect(result.totals).toMatchObject({ embedded: 1, queued: 1 });
    expect(upserts(calls).map((call) => call.params.items)).toEqual([
      [{ id: cardId, text: "already embedded", type: "text" }],
      [{ id: cardId, text: "already embedded", type: "text" }],
    ]);
    expect(await rowOf(t, cardId)).toMatchObject({
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  test("pages resume from the cursor", async () => {
    stubWorker();
    const t = setup();
    await insertOldCard(t, "one");
    await insertOldCard(t, "two");

    const first = await backfill(t, { batchSize: 1, once: true });
    expect(first).toMatchObject({
      continuationScheduled: false,
      isDone: false,
      totals: { examined: 1, queued: 1 },
    });
    const second = await backfill(t, {
      batchSize: 1,
      cursor: first.continueCursor,
      once: true,
      totals: first.totals,
    });
    expect(second.totals).toMatchObject({ examined: 2, queued: 2 });
  });

  test("userId limits a run to one account", async () => {
    const calls = stubWorker();
    const t = setup();
    await insertOldCard(t, "mine");
    const theirs = await t.run((ctx) =>
      ctx.db.insert("cards", {
        content: "someone else's",
        createdAt: Date.now(),
        savedAt: Date.now(),
        type: "text",
        updatedAt: Date.now(),
        userId: "teak_someone_else",
      })
    );

    const result = await backfill(t, { dryRun: false, userId: USER });
    await runScheduled(t);

    expect(result.totals).toMatchObject({ examined: 1, queued: 1 });
    expect(upserts(calls).map((call) => call.params.items[0].text)).toEqual([
      "mine",
    ]);
    expect(await rowOf(t, theirs)).toBeNull();
  });

  test("leaves accounts being deleted alone", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await insertOldCard(t, "owner is leaving");
    await t.run((ctx) =>
      ctx.db.insert("accountDeletionStates", {
        startedAt: Date.now(),
        userId: USER,
      })
    );

    const result = await backfill(t, { dryRun: false });
    await runScheduled(t);

    expect(result.totals).toMatchObject({
      missing: 1,
      queued: 0,
      skippedDeletingAccounts: 1,
    });
    expect(calls).toEqual([]);
    expect(await rowOf(t, cardId)).toBeNull();
  });

  test("a real run refuses to start without a Core Worker", async () => {
    vi.stubEnv("FILES_BASE", "");
    stubWorker();
    const t = setup();
    await insertOldCard(t, "local stack");

    await expect(backfill(t, { dryRun: false })).rejects.toThrow(
      "files_worker_not_configured"
    );
    expect((await backfill(t)).totals.queued).toBe(1);
  });
});

describe("ledger sweep", () => {
  const sweep = (t: T) =>
    t.action(internal.embedding.sweep.sweepVectorLedger, {});

  test("a healthy ledger reports nothing", async () => {
    stubWorker();
    const t = setup();
    await createCard(t, "fine");
    await runScheduled(t);

    expect(await sweep(t)).toEqual({
      rows: 1,
      staleTombstones: 0,
      cardMissing: 0,
      failedEmbeds: 0,
      lostJobs: 0,
      complete: true,
    });
  });

  test("reports failed deletes, rows of gone cards, failed embeds and lost jobs", async () => {
    stubWorker();
    const t = setup();
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    await insertOldCard(t, "failed embed", {
      attempts: 5,
      lastError: "boom",
    });
    await insertOldCard(t, "lost job", { dueAt: now - 2 * 60 * 60 * 1000 });
    await insertOldCard(t, "due soon", { dueAt: now + 1000 });
    await t.run(async (ctx) => {
      for (const [content, row] of [
        ["delete failing for days", { pendingVectorDeleteAt: now - 2 * day }],
        ["delete just started", { pendingVectorDeleteAt: now - 1000 }],
        ["gone without a tombstone", { hash: "h", shard: 0 }],
      ] as const) {
        const cardId = await ctx.db.insert("cards", {
          content,
          createdAt: now,
          savedAt: now,
          type: "text",
          updatedAt: now,
          userId: USER,
        });
        await ctx.db.insert("cardEmbeddings", {
          cardId,
          userId: USER,
          ...row,
        });
        await ctx.db.delete("cards", cardId);
      }
    });

    expect(await sweep(t)).toEqual({
      rows: 6,
      staleTombstones: 1,
      cardMissing: 1,
      failedEmbeds: 1,
      lostJobs: 1,
      complete: true,
    });
  });
});

describe("ledger repair", () => {
  const HOUR = 60 * 60 * 1000;
  const sweep = (t: T, args: { pagesPerRun?: number } = {}) =>
    t.action(internal.embedding.sweep.sweepVectorLedger, args);

  test("the sweep starts embed jobs that died again", async () => {
    const calls = stubWorker();
    const t = setup();
    const now = Date.now();
    const lost = await insertOldCard(t, "job lost long ago", {
      dueAt: now - 2 * HOUR,
    });
    const dropped = await insertOldCard(t, "job died after its claim", {
      dueAt: now - 15 * 60_000,
      leaseUntil: now - 60_000,
    });
    expect(await sweep(t)).toMatchObject({ lostJobs: 2 });
    await runScheduled(t);

    expect(upserts(calls)).toHaveLength(1);
    for (const cardId of [lost, dropped]) {
      const row = await rowOf(t, cardId);
      expect(row?.hash).toEqual(expect.any(String));
      expect(row?.dueAt).toBeUndefined();
    }
  });

  test("an account that moved to Cloudflare has nothing embedded here", async () => {
    const calls = stubWorker();
    const t = setup();
    const lost = await insertOldCard(t, "due when the account moved", {
      dueAt: Date.now() - 2 * HOUR,
    });
    await t.run((ctx) =>
      ctx.db.insert("users", {
        email: "moved@example.org",
        emailVerified: true,
        movedToCloudflareAt: Date.now(),
        teakUserId: USER,
      })
    );
    const before = await rowOf(t, lost);

    await sweep(t);
    await runScheduled(t);
    const result = await backfill(t, { dryRun: false, force: true });

    expect(calls).toEqual([]);
    expect(await rowOf(t, lost)).toEqual(before);
    expect(result.totals.queued).toBe(0);
  });

  test("the sweep retries a vector delete that gave up a day ago", async () => {
    const calls = stubWorker();
    const t = setup();
    const cardId = await insertOldCard(t, "deleted", {
      hash: "h",
      pendingVectorDeleteAt: Date.now() - 2 * 24 * HOUR,
      shard: 0,
    });
    await t.run((ctx) => ctx.db.delete("cards", cardId));
    expect(await sweep(t)).toMatchObject({ staleTombstones: 1 });
    await runScheduled(t);

    expect(calls.filter((call) => call.op === "vector-delete")).toEqual([
      { op: "vector-delete", params: { ids: [cardId], shard: 0 } },
    ]);
    expect(await rowOf(t, cardId)).toBeNull();
  });

  test("a vector delete that gives up parks a tombstone for the sweep", async () => {
    const calls = stubWorker({ fail: ["vector-delete"] });
    const t = setup();
    const cardId = await insertOldCard(t, "deleted mid-embed");
    await t.run((ctx) => ctx.db.delete("cards", cardId));
    await t.action(internal.embedding.embedCard.deleteVectorIds, {
      attempt: 5,
      ids: [cardId],
      shard: 3,
      userId: USER,
    });
    expect(calls.filter((call) => call.op === "vector-delete")).toHaveLength(1);
    expect(await rowOf(t, cardId)).toMatchObject({
      pendingVectorDeleteAt: expect.any(Number),
      shard: 3,
      userId: USER,
    });
  });

  test("the sweep works through a big ledger in bounded runs", async () => {
    const calls = stubWorker();
    const t = setup();
    const now = Date.now();
    await t.run(async (ctx) => {
      for (let index = 0; index < 120; index += 1) {
        const cardId = await ctx.db.insert("cards", {
          content: `card ${index}`,
          createdAt: now,
          savedAt: now,
          type: "text",
          updatedAt: now,
          userId: USER,
        });
        await ctx.db.insert("cardEmbeddings", {
          cardId,
          embeddedAt: now,
          hash: "h",
          shard: 0,
          userId: USER,
        });
      }
    });
    const last = await insertOldCard(t, "lost at the end", {
      dueAt: now - 2 * HOUR,
    });

    expect(await sweep(t, { pagesPerRun: 1 })).toMatchObject({
      complete: false,
      lostJobs: 0,
      rows: 100,
    });
    expect(upserts(calls)).toHaveLength(0);
    await runScheduled(t);

    expect(await rowOf(t, last)).toMatchObject({ hash: expect.any(String) });
    expect(await sweep(t)).toMatchObject({ complete: true, rows: 121 });
  });
});

describe("searchByMeaning", () => {
  test("queries only the user's namespace and describes only their cards", async () => {
    const t = setup();
    const placeholder = stubWorker();
    const cardId = await createCard(t, "Teak decks shrug off rain");
    await runScheduled(t);
    expect(upserts(placeholder)).toHaveLength(1);
    const strangers = await t.run((ctx) =>
      ctx.db.insert("cards", {
        content: "someone else's card",
        createdAt: Date.now(),
        savedAt: Date.now(),
        type: "text",
        updatedAt: Date.now(),
        userId: "teak_someone_else",
      })
    );
    const calls = stubWorker({
      matches: [
        { id: cardId, score: 0.81 },
        { id: strangers, score: 0.4 },
      ],
    });

    const results = await t.action(internal.embedding.inspect.searchByMeaning, {
      text: "furniture wood that survives rain",
      userId: USER,
    });

    expect(calls).toEqual([
      {
        op: "vector-query",
        params: {
          namespace: USER,
          shard: 0,
          text: "furniture wood that survives rain",
          topK: 10,
        },
      },
    ]);
    expect(results).toEqual([
      { cardId, preview: "Teak decks shrug off rain", score: 0.81 },
      { cardId: strangers, preview: null, score: 0.4 },
    ]);
  });
});
