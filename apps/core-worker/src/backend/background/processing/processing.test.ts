import { beforeEach, describe, expect, test } from "bun:test";
import { filesCardKeyPrefix, sha256Hex } from "@teak/files-protocol";
import { articleTextObjectKey } from "@teak/shared/article";
import { documentTextObjectKey } from "@teak/shared/documentText";
import { eq } from "drizzle-orm";
import * as globalSchema from "../../global/schema";
import { bucketServing } from "../../test/coreOps";
import { type PortRequest, servePorts } from "../../test/fakeCore";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents } from "../../test/writeCalls";
import * as vault from "../../vault/schema";
import { type BackgroundEnv, backgroundContext } from "../context";
import type { CoreBackground } from "../core";
import { flushOutbox } from "../dispatch";
import { WORKFLOW_PORTS } from "../registry";

// Card processing's vault functions in a test vault, called as a run calls
// them: by name, with the run's guard, alone or in a batch.

let world: Scenario;
let now: number;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  now = Date.now() + 5000;
});

const PREFIX = filesCardKeyPrefix("", TEAK_USER);

const bg = (env: Partial<BackgroundEnv> = {}) =>
  backgroundContext(
    world.writeStores,
    { ...world.env, ...env },
    TEAK_USER,
    () => now
  );

const rpc = (request: PortRequest, env: Partial<BackgroundEnv> = {}) => {
  const context = bg(env);
  return servePorts(
    WORKFLOW_PORTS,
    { background: context, write: context.write },
    request
  );
};

interface Guard {
  cardId: string;
  rev: number;
}

const call = (name: string, args: Record<string, unknown>, guard?: Guard) =>
  rpc({ args, name, ...(guard && { guard }) });

/** The value of a call that must succeed. */
const ok = async (answer: ReturnType<typeof rpc>): Promise<any> => {
  const settled = await answer;
  if (!settled.ok) {
    throw new Error(JSON.stringify(settled.error));
  }
  return settled.value;
};

const mutate = (name: string, args: Record<string, unknown>, guard?: Guard) =>
  ok(call(name, args, guard));

const putCard = async (fields: Record<string, unknown> = {}) => {
  const row = doc("cards", {
    userId: TEAK_USER,
    type: "link",
    url: "https://example.com/post",
    content: "https://example.com/post",
    createdAt: 1000,
    updatedAt: 1000,
    savedAt: 1000,
    processingRev: 1,
    ...fields,
  });
  await world.put("cards", [row]);
  return row._id;
};

const card = (id: string): Record<string, any> | undefined =>
  documents(world, vault.cards).find((row) => row._id === id);

const outbox = () => documents(world, vault.workflowDispatches);

const deletedKeys = () =>
  outbox()
    .filter((row) => row.kind === "deleteObjects")
    .flatMap((row) => row.keys);

const fakeCore = (): CoreBackground => ({
  aiBackfill: () => Promise.resolve(),
  dispatch: (_vault, items) =>
    Promise.resolve({
      results: items.map((_, index) => ({ index, ok: true })),
    }),
  endings: () => Promise.resolve([]),
  events: () => Promise.resolve({ results: [] }),
});

describe("card processing's vault functions", () => {
  test("refuses a write without its run's guard, from a stale run, or for a card gone", async () => {
    const id = await putCard({ processingStatus: {} });
    const stages = { cardId: id, stages: ["metadata"] };
    const name = "markStagesInProgress";
    expect(await call(name, stages)).toMatchObject({
      ok: false,
      error: { message: `${name} needs the run's guard` },
    });
    expect(await call(name, stages, { cardId: id, rev: 0 })).toMatchObject({
      ok: false,
      error: { code: "stale_processing_revision" },
    });
    const gone = "k0000000000000000000000000000zzz";
    expect(
      await call(
        name,
        { cardId: gone, stages: ["metadata"] },
        {
          cardId: gone,
          rev: 1,
        }
      )
    ).toMatchObject({ ok: false, error: { code: "card_missing" } });
    expect(card(id)?.processingStatus).toEqual({});
    expect(await mutate(name, stages, { cardId: id, rev: 1 })).toBe(true);
    expect(card(id)?.processingStatus.metadata).toEqual({
      status: "in_progress",
      startedAt: now,
    });
  });

  test("runs a batch in one transaction, and applies none of one that fails", async () => {
    const id = await putCard();
    const guard = { cardId: id, rev: 1 };
    const archiveKey = `${PREFIX}/${id}/page-archive/r1-archive.html`;
    const batch = (key: string) =>
      rpc({
        guard,
        ops: [
          {
            args: { cardId: id, status: "in_progress" },
            name: "markPageArchiveStage",
          },
          { args: { key, userId: TEAK_USER }, name: "registerObject" },
        ],
      });
    expect(await batch("elsewhere/archive.html")).toMatchObject({
      ok: false,
      error: { index: 1, message: "invalid_storage_key_namespace" },
    });
    expect(card(id)?.processingStatus).toBeUndefined();
    expect(await batch(archiveKey)).toEqual({ ok: true, value: [true, true] });
    expect(card(id)?.processingStatus.archive.status).toBe("in_progress");
    const owned = await world.stores.global
      .select()
      .from(globalSchema.accountStorageObjects)
      .where(eq(globalSchema.accountStorageObjects.key, archiveKey));
    expect(owned).toMatchObject([{ userId: TEAK_USER, key: archiveKey }]);
  });

  test("registers no object for an account being deleted", async () => {
    await world.put("accountDeletionStates", [
      doc("accountDeletionStates", { userId: TEAK_USER, startedAt: 1 }),
    ]);
    const key = `${PREFIX}/k1/thumbnail/a.webp`;
    expect(
      await mutate("registerObject", {
        key,
        userId: TEAK_USER,
      })
    ).toBe(false);
    expect(
      await world.stores.global
        .select()
        .from(globalSchema.accountStorageObjects)
    ).toEqual([]);
  });
});

describe("a run's writes", () => {
  test("store a document's text, a transcript and a podcast's audio", async () => {
    const id = await putCard({ type: "document" });
    const guard = { cardId: id, rev: 1 };
    const digest = await sha256Hex("Quarterly figures");
    const key = documentTextObjectKey(PREFIX, id, digest);
    const save = (textKey: string) =>
      call(
        "saveDocumentText",
        {
          cardId: id,
          key: textKey,
          text: "Quarterly figures",
          charCount: 17,
          truncated: false,
        },
        guard
      );
    expect(await save(`${PREFIX}/${id}/document-text/x.txt`)).toMatchObject({
      ok: false,
      error: { message: "document_text_invalid_key" },
    });
    expect(await ok(save(key))).toBe(true);
    expect(card(id)).toMatchObject({
      documentTextKey: key,
      hasExtractedText: true,
      extractedTextCharCount: 17,
    });
    expect(
      documents(world, vault.cardTextContents).map((row) => [
        row.kind,
        row.text,
        row.sourceKey,
      ])
    ).toEqual([["document", "Quarterly figures", key]]);

    await mutate(
      "updateCardAI",
      { cardId: id, aiTranscript: "Hello and welcome to the show" },
      guard
    );
    expect(card(id)).toMatchObject({
      aiTranscriptCharCount: 29,
      aiTranscriptPreview: "Hello and welcome to the show",
    });
    expect(
      documents(world, vault.cardTextContents)
        .filter((row) => row.kind === "transcript")
        .map((row) => row.text)
    ).toEqual(["Hello and welcome to the show"]);

    // Forgetting a deleted file needs no guard; recording one does.
    const audio = `${PREFIX}/${id}/podcast-audio/a.mp3`;
    const track = (stored: boolean, withGuard?: Guard) =>
      call("trackPodcastAudio", { cardId: id, key: audio, stored }, withGuard);
    expect((await track(true)).ok).toBe(false);
    expect(await ok(track(true, guard))).toBe(true);
    expect(card(id)?.workflowArtifactKeys).toEqual([audio]);
    expect(await ok(track(false))).toBe(true);
    expect(card(id)?.workflowArtifactKeys).toEqual([]);
  });

  test("save a link's article, replace it, and drop it", async () => {
    const id = await putCard({
      pageArchive: {
        storageKey: `${PREFIX}/k1/page-archive/r1.html`,
        bytes: 1,
        kind: "full",
        source: "server",
        capturedAt: 1,
        sourceUrl: "https://example.com/post",
      },
    });
    const guard = { cardId: id, rev: 1 };
    const articleKey = async (markdown: string) =>
      articleTextObjectKey(PREFIX, id, 1, await sha256Hex(markdown));
    const save = async (markdown: string) => {
      const textKey = await articleKey(markdown);
      await mutate(
        "saveArticleText",
        {
          cardId: id,
          textKey,
          searchText: markdown,
          charCount: markdown.length,
          truncated: false,
          article: { imageKeys: [], wordCount: 240, title: "Gardens" },
        },
        guard
      );
      return textKey;
    };
    const first = await save("A quiet garden grows.");
    expect(card(id)).toMatchObject({
      article: { status: "ready", textKey: first, readingMinutes: 1 },
      documentTextKey: first,
      hasExtractedText: true,
      processingStatus: { article: { status: "completed" } },
    });
    const second = await save("A louder garden grows.");
    expect(deletedKeys()).toEqual([first]);
    expect(
      documents(world, vault.cardTextContents).map((row) => row.sourceKey)
    ).toEqual([second]);
    await mutate("recordNoArticle", { cardId: id, wordCount: 12 }, guard);
    expect(card(id)?.article).toEqual({ status: "none", extractedAt: now });
    expect(card(id)?.documentTextKey).toBeUndefined();
    expect(documents(world, vault.cardTextContents)).toEqual([]);
    expect(deletedKeys()).toEqual([first, second]);
  });

  test("anchor imported highlights once the article is saved", async () => {
    const id = await putCard({ hasHighlights: true, highlightCount: 1 });
    await world.put("highlights", [
      doc("highlights", {
        userId: TEAK_USER,
        cardId: id,
        quote: "quiet garden",
        unanchored: true,
        source: "import",
        createdAt: 1,
        updatedAt: 1,
      }),
    ]);
    const markdown = "A quiet garden grows slowly in the shade.";
    const textKey = articleTextObjectKey(
      PREFIX,
      id,
      1,
      await sha256Hex(markdown)
    );
    await mutate(
      "saveArticleText",
      {
        cardId: id,
        textKey,
        searchText: markdown,
        charCount: markdown.length,
        truncated: false,
        article: { imageKeys: [], wordCount: 8 },
      },
      { cardId: id, rev: 1 }
    );
    expect(
      outbox().find((row) => row.kind === "anchorPendingHighlights")
    ).toMatchObject({ params: { cardId: id }, state: "pending" });
    const { bucket, read } = bucketServing(markdown);
    await flushOutbox(bg({ BUCKET: bucket, CORE_BACKGROUND: fakeCore() }));
    expect(read).toEqual([textKey]);
    const [row] = documents(world, vault.highlights);
    expect(row).toMatchObject({
      quote: "quiet garden",
      start: 2,
      end: 14,
      articleKey: textKey,
    });
    expect(row?.unanchored).toBeUndefined();
    expect(card(id)?.highlightCount).toBe(1);
    expect(
      outbox().find((entry) => entry.kind === "anchorPendingHighlights")?.state
    ).toBe("done");
  });

  test("keep arXiv and transcription within their slots", async () => {
    const arxiv = () => mutate("takeArxivSlot", {});
    expect(await arxiv()).toEqual({ retryAfter: 0 });
    // One request every three seconds, three of them queued at most.
    for (const wait of [3000, 6000, 9000]) {
      expect((await arxiv()).retryAfter).toBeCloseTo(wait);
    }
    expect(await arxiv()).toBeNull();

    const transcript = () =>
      mutate("takePodcastTranscriptSlot", {
        userId: TEAK_USER,
      });
    for (let slot = 0; slot < 20; slot += 1) {
      expect(await transcript()).toBe(true);
    }
    expect(await transcript()).toBe(false);
  });

  test("store a blockquote classified as a quote without its markers", async () => {
    const id = await putCard({
      type: "text",
      url: undefined,
      content: "> e2e a quote\n>\n> second line",
    });
    await mutate(
      "recordClassification",
      { cardId: id, confidence: 0.9, type: "quote" },
      { cardId: id, rev: 1 }
    );
    expect(card(id)).toMatchObject({
      type: "quote",
      content: "e2e a quote\n\nsecond line",
    });
  });
});
