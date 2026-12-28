import { articleTextObjectKey } from "@teak/shared/text/article";
import { sha256Hex } from "@teak/shared/files/hash";
import { filesCardKeyPrefix } from "@teak/shared/files/storage";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  type BackgroundEnv,
  backgroundContext,
} from "../../../backend/background/context";
import { outboxFlush } from "../../../backend/background/dispatch";
import * as globalSchema from "../../../backend/global/schema";
import { fakeCoreBindings } from "../../../backend/test/coreBindings";
import { bucketServing } from "../../../backend/test/coreOps";
import { serveVault, type VaultRequest } from "../../../backend/test/fakeCore";
import { selectRows } from "../../../backend/test/storage";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../../backend/test/vaultScenario";
import { documents } from "../../../backend/test/writeCalls";
import * as vault from "../../../backend/vault/schema";
import { eq } from "../../../backend/vault/sqlExpr";
import { documentTextObjectKey } from "../../../storage/documentText";

let world: Scenario;
let now: number;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      now = Date.now() + 5000;
    })
  )
);

const PREFIX = filesCardKeyPrefix("", TEAK_USER);

const bg = (env: Partial<BackgroundEnv> = {}) =>
  backgroundContext(
    world.writeStores,
    { ...world.env, ...env },
    TEAK_USER,
    () => now
  );

const rpc = (request: VaultRequest, env: Partial<BackgroundEnv> = {}) =>
  serveVault(bg(env), request);

interface Guard {
  cardId: string;
  rev: number;
}

const call = (name: string, args: Record<string, unknown>, guard?: Guard) =>
  rpc({ args, name, ...(guard && { guard }) });

/** The value of a call that must succeed. */
const ok = Effect.fnUntraced(function* (
  answer: ReturnType<typeof rpc>
): Effect.fn.Return<any, unknown> {
  const settled = yield* answer;
  if (!settled.ok) {
    throw new Error(JSON.stringify(settled.error));
  }
  return settled.value;
});

const mutate = (name: string, args: Record<string, unknown>, guard?: Guard) =>
  ok(call(name, args, guard));

const putCard = Effect.fnUntraced(function* (
  fields: Record<string, unknown> = {}
) {
  const row = doc("cards", {
    type: "link",
    url: "https://example.com/post",
    content: "https://example.com/post",
    createdAt: 1000,
    updatedAt: 1000,
    savedAt: 1000,
    processingRev: 1,
    ...fields,
  });
  yield* world.put("cards", [row]);
  return row.id;
});

const card = (id: string): Record<string, any> | undefined =>
  documents(world, vault.cards).find((row) => row.id === id);

const outbox = () => documents(world, vault.workflowDispatches);

const deletedKeys = () =>
  outbox()
    .filter((row) => row.kind === "deleteObjects")
    .flatMap((row) => row.keys);

describe("card processing's vault functions", () => {
  it.live(
    "refuses a write without its run's guard, from a stale run, or for a card gone",
    () =>
      Effect.gen(function* () {
        const id = yield* putCard({ processingStatus: {} });
        const stages = { cardId: id, stages: ["metadata"] };
        const name = "markStagesInProgress";
        expect(yield* call(name, stages)).toMatchObject({
          ok: false,
          error: { message: "This call needs the run's guard" },
        });
        expect(yield* call(name, stages, { cardId: id, rev: 0 })).toMatchObject(
          {
            ok: false,
            error: { code: "stale_processing_revision" },
          }
        );
        const gone = "k0000000000000000000000000000zzz";
        expect(
          yield* call(
            name,
            { cardId: gone, stages: ["metadata"] },
            {
              cardId: gone,
              rev: 1,
            }
          )
        ).toMatchObject({ ok: false, error: { code: "card_missing" } });
        expect(card(id)?.processingStatus).toEqual({});
        expect(yield* mutate(name, stages, { cardId: id, rev: 1 })).toBe(true);
        expect(card(id)?.processingStatus.metadata).toEqual({
          status: "in_progress",
          startedAt: now,
        });
      })
  );

  it.live(
    "marks the saved copy's stage and registers its key in one transaction, or neither",
    () =>
      Effect.gen(function* () {
        const id = yield* putCard();
        const guard = { cardId: id, rev: 1 };
        const archiveKey = `${PREFIX}/${id}/page-archive/r1-archive.html`;
        const start = (key: string) =>
          call(
            "startPageArchive",
            { cardId: id, key, userId: TEAK_USER },
            guard
          );
        expect(yield* start("elsewhere/archive.html")).toMatchObject({
          ok: false,
          error: { message: "invalid_storage_key_namespace" },
        });
        expect(card(id)?.processingStatus).toBeUndefined();
        expect(yield* start(archiveKey)).toEqual({ ok: true, value: true });
        expect(card(id)?.processingStatus.archive.status).toBe("in_progress");
        const owned = yield* selectRows(
          world.stores.global,
          globalSchema.accountStorageObjects,
          eq(globalSchema.accountStorageObjects.key, archiveKey)
        );
        expect(owned).toMatchObject([{ userId: TEAK_USER, key: archiveKey }]);
      })
  );

  it.live("refuses a whole call when one of its writes fails", () =>
    Effect.gen(function* () {
      const id = yield* putCard({ processingStatus: {} });
      const guard = { cardId: id, rev: 1 };
      expect(
        yield* call(
          "loadAndMark",
          {
            cardId: id,
            held: [
              {
                kind: "link_metadata",
                args: { cardId: id, status: "completed" },
              },
            ],
            stages: ["metadata"],
          },
          guard
        )
      ).toMatchObject({ ok: true });
      expect(card(id)?.processingStatus.metadata.status).toBe("in_progress");
      const before = card(id);
      expect(
        yield* call(
          "registerObjects",
          {
            keys: [`${PREFIX}/${id}/a.webp`, "elsewhere/b.webp"],
            userId: TEAK_USER,
          },
          guard
        )
      ).toMatchObject({
        ok: false,
        error: { message: "invalid_storage_key_namespace" },
      });
      expect(card(id)).toEqual(before);
    })
  );

  it.live("registers no object for an account being deleted", () =>
    Effect.gen(function* () {
      yield* world.put("accountDeletionStates", [
        doc("accountDeletionStates", { userId: TEAK_USER, startedAt: 1 }),
      ]);
      const key = `${PREFIX}/k1/thumbnail/a.webp`;
      expect(
        yield* mutate("registerObjects", {
          keys: [key],
          userId: TEAK_USER,
        })
      ).toBe(false);
      expect(
        yield* selectRows(
          world.stores.global,
          globalSchema.accountStorageObjects
        )
      ).toEqual([]);
    })
  );
});

describe("a run's writes", () => {
  it.live("store a document's text, a transcript and a podcast's audio", () =>
    Effect.gen(function* () {
      const id = yield* putCard({ type: "document" });
      const guard = { cardId: id, rev: 1 };
      const digest = yield* Effect.promise(() =>
        sha256Hex("Quarterly figures")
      );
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
      expect(yield* save(`${PREFIX}/${id}/document-text/x.txt`)).toMatchObject({
        ok: false,
        error: { message: "document_text_invalid_key" },
      });
      expect(yield* ok(save(key))).toBe(true);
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

      yield* mutate(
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

      const audio = `${PREFIX}/${id}/podcast-audio/a.mp3`;
      const track = (stored: boolean, withGuard?: Guard) =>
        call(
          "trackPodcastAudio",
          { cardId: id, key: audio, stored },
          withGuard
        );
      expect((yield* track(true)).ok).toBe(false);
      expect(yield* ok(track(true, guard))).toBe(true);
      expect(card(id)?.workflowArtifactKeys).toEqual([audio]);
      expect(yield* ok(track(false))).toBe(true);
      expect(card(id)?.workflowArtifactKeys).toEqual([]);
    })
  );

  it.live("save a link's article, replace it, and drop it", () =>
    Effect.gen(function* () {
      const id = yield* putCard({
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
      const articleKey = Effect.fnUntraced(function* (markdown: string) {
        return articleTextObjectKey(
          PREFIX,
          id,
          1,
          yield* Effect.promise(() => sha256Hex(markdown))
        );
      });
      const save = Effect.fnUntraced(function* (markdown: string) {
        const textKey = yield* articleKey(markdown);
        yield* mutate(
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
      });
      const first = yield* save("A quiet garden grows.");
      expect(card(id)).toMatchObject({
        article: { status: "ready", textKey: first, readingMinutes: 1 },
        documentTextKey: first,
        hasExtractedText: true,
        processingStatus: { article: { status: "completed" } },
      });
      const second = yield* save("A louder garden grows.");
      expect(deletedKeys()).toEqual([first]);
      expect(
        documents(world, vault.cardTextContents).map((row) => row.sourceKey)
      ).toEqual([second]);
      yield* mutate("recordNoArticle", { cardId: id, wordCount: 12 }, guard);
      expect(card(id)?.article).toEqual({ status: "none", extractedAt: now });
      expect(card(id)?.documentTextKey).toBeUndefined();
      expect(documents(world, vault.cardTextContents)).toEqual([]);
      expect(deletedKeys()).toEqual([first, second]);
    })
  );

  it.live("anchor imported highlights once the article is saved", () =>
    Effect.gen(function* () {
      const id = yield* putCard({ hasHighlights: true, highlightCount: 1 });
      yield* world.put("highlights", [
        doc("highlights", {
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
        yield* Effect.promise(() => sha256Hex(markdown))
      );
      yield* mutate(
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
      yield* outboxFlush(bg({ BUCKET: bucket, ...fakeCoreBindings().env }));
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
        outbox().find((entry) => entry.kind === "anchorPendingHighlights")
          ?.state
      ).toBe("done");
    })
  );

  it.live("keep arXiv and transcription within their slots", () =>
    Effect.gen(function* () {
      const arxiv = () => mutate("takeArxivSlot", {});
      expect(yield* arxiv()).toEqual({ retryAfter: 0 });
      for (const wait of [3000, 6000, 9000]) {
        expect((yield* arxiv()).retryAfter).toBeCloseTo(wait);
      }
      expect(yield* arxiv()).toBeNull();

      const transcript = () =>
        mutate("takePodcastTranscriptSlot", {
          userId: TEAK_USER,
        });
      for (let slot = 0; slot < 20; slot += 1) {
        expect(yield* transcript()).toBe(true);
      }
      expect(yield* transcript()).toBe(false);
    })
  );

  it.live("store a blockquote classified as a quote without its markers", () =>
    Effect.gen(function* () {
      const id = yield* putCard({
        type: "text",
        url: undefined,
        content: "> e2e a quote\n>\n> second line",
      });
      yield* mutate(
        "recordClassification",
        { cardId: id, confidence: 0.9, type: "quote" },
        { cardId: id, rev: 1 }
      );
      expect(card(id)).toMatchObject({
        type: "quote",
        content: "e2e a quote\n\nsecond line",
      });
    })
  );
});
