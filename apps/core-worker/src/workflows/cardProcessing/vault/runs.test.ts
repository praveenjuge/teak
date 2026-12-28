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
import { completeRun, outboxFlush } from "../../../backend/background/dispatch";
import { fakeCoreBindings } from "../../../backend/test/coreBindings";
import { serveVault } from "../../../backend/test/fakeCore";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../../backend/test/vaultScenario";
import { asUser, documents } from "../../../backend/test/writeCalls";
import * as vault from "../../../backend/vault/schema";
import { queueAiBackfill, runAiBackfill } from "./backfill";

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
    {
      ...world.env,
      ...fakeCoreBindings().env,
      ...env,
    },
    TEAK_USER,
    () => now
  );

const mutate = Effect.fnUntraced(function* (
  name: string,
  args: Record<string, unknown>,
  guard?: { cardId: string; rev: number }
) {
  const answer = yield* serveVault(bg(), {
    args,
    name,
    ...(guard && { guard }),
  });
  if (!answer.ok) {
    throw new Error(JSON.stringify(answer.error));
  }
  return answer.value;
});

const app = (
  name: Parameters<typeof asUser>[1],
  call?: Parameters<typeof asUser>[2]
) => asUser(world, name, call);

const createCard = Effect.fnUntraced(function* (args: Record<string, unknown>) {
  const answer = yield* app("createCard", { body: args });
  expect(answer.status).toBe(200);
  return answer.body.cardId as string;
});

const createFolder = Effect.fnUntraced(function* (
  args: Record<string, unknown>
) {
  const answer = yield* app("createFolder", { body: args });
  expect(answer.status).toBe(201);
  return answer.body.id as string;
});

const card = (id: string): Record<string, any> | undefined =>
  documents(world, vault.cards).find((row) => row.id === id);

const runs = (id: string) =>
  documents(world, vault.workflowDispatches).filter(
    (row) => row.kind === "cardProcessing" && row.cardId === id
  );

const outbox = () =>
  documents(world, vault.workflowDispatches) as Record<string, any>[];

const events = (name: string) =>
  documents(world, vault.workflowDispatches).filter(
    (row) => row.kind === "analyticsEvent" && row.params.event === name
  );

const endRun = Effect.fnUntraced(function* (
  id: string,
  status: "complete" | "errored",
  error?: string
) {
  yield* outboxFlush(bg());
  const run = runs(id).find((row) => row.state === "sent");
  yield* bg().writing((ctx) =>
    completeRun(ctx, {
      instanceId: run?.instanceId as string,
      status,
      ...(error ? { error } : {}),
    })
  );
  return run;
});

describe("a card's run", () => {
  it.live(
    "starts a reset card over as it is sent, and Refresh details is limited",
    () =>
      Effect.gen(function* () {
        const [row] = [
          doc("cards", {
            type: "link",
            url: "https://example.com/tart",
            content: "https://example.com/tart",
            createdAt: 1000,
            updatedAt: 1000,
            savedAt: 1000,
            processingRev: 1,
            aiTags: ["dessert"],
            aiSummary: "A tart",
            aiLanguage: "en",
            aiBackfillAttempts: 2,
            metadataStatus: "completed",
            metadata: { linkPreview: { status: "success", title: "Tart" } },
            processingStatus: {
              classify: { status: "completed", completedAt: 1 },
              metadata: { status: "completed", completedAt: 1 },
              archive: { status: "completed", completedAt: 1 },
              article: { status: "completed", completedAt: 1 },
            },
          }),
        ];
        yield* world.put("cards", [row]);
        const id = row.id;
        const refresh = yield* app("refreshCard", { params: { cardId: id } });
        expect(refresh.body).toMatchObject({ cardId: id });
        expect(runs(id)).toMatchObject([
          { params: { cardId: id, rev: 2, refresh: true }, reset: true },
        ]);
        expect(card(id)?.aiTags).toEqual(["dessert"]);

        yield* outboxFlush(bg());
        const reset = card(id);
        expect(reset?.aiTags).toBeUndefined();
        expect(reset?.aiSummary).toBeUndefined();
        expect(reset?.aiLanguage).toBeUndefined();
        expect(reset?.aiBackfillAttempts).toBeUndefined();
        expect(reset).toMatchObject({
          aiPending: true,
          metadataStatus: "pending",
          processingStatus: {
            classify: { status: "completed" },
            categorize: { status: "pending" },
            metadata: { status: "pending" },
            archive: { status: "pending" },
            article: { status: "pending" },
          },
        });
        expect(runs(id)[0]?.state).toBe("sent");
        expect(runs(id)[0]?.reset).toBeUndefined();

        const again = yield* app("refreshCard", { params: { cardId: id } });
        expect(again.body).toMatchObject({
          code: "RATE_LIMITED",
          error: "This card is already refreshing. Try again in a minute.",
          retryAt: expect.any(Number),
        });
        yield* app("deleteCard", { params: { cardId: id } });
        expect(
          (yield* app("refreshCard", { params: { cardId: id } })).body
        ).toMatchObject({ code: "CONFLICT" });
      })
  );

  it.live(
    "fails a dead run's unfinished stages, and still gives a link its saved copy",
    () =>
      Effect.gen(function* () {
        const id = yield* createCard({
          content: "https://example.com/post",
          cardType: "link",
        });
        yield* endRun(id, "errored", "boom");
        expect(card(id)).toMatchObject({
          processingRev: 2,
          processingStatus: {
            categorize: { status: "failed", error: "workflow_failed" },
            metadata: { status: "failed", error: "workflow_failed" },
            archive: { status: "pending" },
            article: { status: "pending" },
          },
        });
        expect(runs(id).at(-1)).toMatchObject({
          state: "pending",
          params: { cardId: id, rev: 2, archiveOnly: true },
        });
        expect(events("card_processing_failed")).toHaveLength(1);
      })
  );

  it.live(
    "gives a page the extension sent during a run its own archive run",
    () =>
      Effect.gen(function* () {
        const id = yield* createCard({
          content: "https://example.com/post",
          cardType: "link",
        });
        yield* outboxFlush(bg());
        yield* bg().writing((ctx) =>
          ctx.docs.patch(vault.cards, id, {
            pendingPageSnapshotKey: `${PREFIX}/${id}/page-snapshot/s.html`,
            pendingPageSnapshotAt: now,
          })
        );
        yield* endRun(id, "complete");
        expect(card(id)?.processingRev).toBe(2);
        expect(runs(id).at(-1)).toMatchObject({
          params: { archiveOnly: true, rev: 2 },
        });
      })
  );
});

describe("filing by folder rules", () => {
  it.live(
    "files a card when its AI tags are in, adding the folder's tags",
    () =>
      Effect.gen(function* () {
        const folderId = yield* createFolder({
          name: "Kitchen",
          autoFileQuery: "tag:recipes",
          autoTags: ["kitchen"],
        });
        const id = yield* createCard({
          content: "Lemon curd",
          cardType: "text",
        });
        const guard = { cardId: id, rev: 1 };
        yield* mutate(
          "updateCardAI",
          { cardId: id, aiTags: ["recipes"], aiSummary: "Curd" },
          guard
        );
        expect(card(id)).toMatchObject({
          folderIds: [folderId],
          tags: ["kitchen"],
          aiTags: ["recipes"],
        });
        expect(documents(world, vault.folderRuleApplications)).toMatchObject([
          { cardId: id, folderId, filed: true },
        ]);
        yield* app("setCardFolders", {
          params: { cardId: id },
          body: { folderIds: [] },
        });
        yield* mutate(
          "updateCardAI",
          { cardId: id, aiTags: ["recipes", "lemon"] },
          guard
        );
        expect(card(id)?.folderIds).toBeUndefined();
      })
  );

  it.live(
    "files a card whose run ended without AI tags, not one AI still owes",
    () =>
      Effect.gen(function* () {
        const folderId = yield* createFolder({
          name: "Later",
          autoFileQuery: "tag:later",
        });
        const failed = yield* createCard({ content: "One", tags: ["later"] });
        const waiting = yield* createCard({ content: "Two", tags: ["later"] });
        yield* mutate(
          "updateCardProcessing",
          {
            cardId: failed,
            processingStatus: { metadata: { status: "failed", error: "ai" } },
          },
          { cardId: failed, rev: 1 }
        );
        yield* endRun(failed, "complete");
        yield* endRun(waiting, "complete");
        expect(card(failed)?.folderIds).toEqual([folderId]);
        expect(card(waiting)?.folderIds).toBeUndefined();
      })
  );
});

describe("Refresh details' media links", () => {
  it.live(
    "signs a fresh link to an object the card shows, and refuses others",
    () =>
      Effect.gen(function* () {
        const thumbnail = `${PREFIX}/k1/thumbnail/a.webp`;
        const own = doc("cards", {
          type: "image",
          content: "",
          createdAt: 1,
          updatedAt: 1,
          thumbnailKey: thumbnail,
        });
        yield* world.put("cards", [own]);
        const refresh = (cardId: string, key: string, rendition?: string) =>
          app("refreshCardMediaUrl", {
            params: { cardId },
            body: { key, ...(rendition ? { rendition } : {}) },
          });
        const signed = yield* refresh(own.id, thumbnail);
        expect(signed.status).toBe(200);
        expect(signed.body.url).toStartWith(
          `${world.env.FILES_BASE}/${thumbnail}`
        );
        const grid = yield* refresh(own.id, thumbnail, "grid");
        expect(grid.body.url).toContain("/grid/");
        expect((yield* refresh(own.id, `${PREFIX}/k1/other.webp`)).status).toBe(
          404
        );
      })
  );
});

describe("the AI backfill", () => {
  const putWaiting = Effect.fnUntraced(function* (
    fields: Record<string, unknown> = {}
  ) {
    const row = doc("cards", {
      type: "text",
      content: "Waiting for AI",
      createdAt: now - 10 * 60 * 1000,
      updatedAt: 1,
      processingRev: 3,
      aiPending: true,
      ...fields,
    });
    yield* world.put("cards", [row]);
    return row.id;
  });

  it.live("queues an AI-only run for each card AI never reached", () =>
    Effect.gen(function* () {
      const id = yield* putWaiting();
      const second = yield* putWaiting();
      const fresh = yield* putWaiting({ createdAt: now - 60 * 1000 });
      yield* runAiBackfill(bg());
      const queued = outbox().filter((row) => row.kind === "cardProcessing");
      expect(queued.map((row) => row.params)).toEqual(
        expect.arrayContaining([
          { cardId: id, metadataOnly: true, rev: 4 },
          { cardId: second, metadataOnly: true, rev: 4 },
        ])
      );
      expect(queued).toHaveLength(2);
      const [first, next] = queued
        .map((row) => row.notBefore as number)
        .toSorted((a, b) => a - b);
      expect((next ?? 0) - (first ?? 0)).toBeGreaterThan(0);
      expect(card(id)?.aiBackfillAttempts).toBe(1);
      expect(card(fresh)?.aiBackfillAttempts).toBeUndefined();

      // Its run is queued already: another sweep doesn't replace it.
      yield* runAiBackfill(bg());
      expect(card(id)).toMatchObject({
        aiBackfillAttempts: 1,
        processingRev: 4,
      });
    })
  );

  it.live("gives up on a card after a day of attempts", () =>
    Effect.gen(function* () {
      const id = yield* putWaiting({ aiBackfillAttempts: 4 });
      expect(yield* bg().writing(queueAiBackfill)).toEqual({
        exhausted: 1,
        queued: 0,
      });
      expect(card(id)).toMatchObject({
        aiTags: [],
        processingStatus: {
          metadata: { status: "failed", error: "ai_backfill_exhausted" },
        },
      });
      expect(card(id)?.aiPending).toBeUndefined();
    })
  );
});
