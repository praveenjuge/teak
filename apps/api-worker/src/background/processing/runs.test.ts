import { beforeEach, describe, expect, test } from "bun:test";
import { filesCardKeyPrefix } from "@teak/files-protocol";
import { convexToJson, type Value } from "convex/values";
import {
  doc,
  OTHER_USER,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents, writeApp, writeV1 } from "../../test/writeCalls";
import * as vault from "../../vault/schema";
import { type BackgroundEnv, backgroundContext } from "../context";
import type { CoreBackground } from "../core";
import { completeRun, flushOutbox } from "../dispatch";
import { serveGateway } from "../gateway";
import { GATEWAY_FUNCTIONS } from "../registry";
import { runAiBackfill } from "./backfill";

// A card's processing run from the vault's side: what happens as it is sent
// (a reset), when it dies or ends (failed stages, the saved copy, filing by
// folder rules), Refresh details that starts one, and the AI backfill.

let world: Scenario;
let now: number;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  now = Date.now() + 5000;
});

const PREFIX = filesCardKeyPrefix("", TEAK_USER);

const fakeCore = (
  aiBackfill: CoreBackground["aiBackfill"] = () => Promise.resolve()
): CoreBackground => ({
  aiBackfill,
  dispatch: (_vault, items) =>
    Promise.resolve({
      results: items.map((_, index) => ({ index, ok: true })),
    }),
  endings: () => Promise.resolve([]),
  events: () => Promise.resolve({ results: [] }),
});

const bg = (env: Partial<BackgroundEnv> = {}) =>
  backgroundContext(
    world.writeStores,
    {
      ...world.env,
      CORE_BACKGROUND: fakeCore(),
      TEAK_API_SERVES_WRITES: "true",
      ...env,
    },
    TEAK_USER,
    () => now
  );

const mutate = async (
  name: string,
  args: Record<string, unknown>,
  guard?: { cardId: string; rev: number }
) => {
  const context = bg();
  const answer = await serveGateway(
    GATEWAY_FUNCTIONS,
    { background: context, write: context.write },
    {
      args: convexToJson(args as Value),
      kind: "mutation",
      name,
      ...(guard && { guard }),
    }
  );
  if (!answer.ok) {
    throw new Error(JSON.stringify(answer.error));
  }
  return answer.value as any;
};

const app = (name: string, args: Record<string, unknown>) =>
  writeApp(world, name as never, args);

const createCard = async (args: Record<string, unknown>) => {
  const answer = await app("cards:createCard", args);
  expect(answer.status).toBe(200);
  return answer.body as string;
};

const createFolder = async (args: Record<string, unknown>) => {
  const answer = await app("folders:createFolder", args);
  expect(answer.status).toBe(200);
  return answer.body._id as string;
};

const card = (id: string): Record<string, any> | undefined =>
  documents(world, vault.cards).find((row) => row._id === id);

const runs = (id: string) =>
  documents(world, vault.workflowDispatches).filter(
    (row) => row.kind === "cardProcessing" && row.cardId === id
  );

const events = (name: string) =>
  documents(world, vault.workflowDispatches).filter(
    (row) => row.kind === "analyticsEvent" && row.params.event === name
  );

/** Sends the due runs, then reports how the card's current run ended. */
const endRun = async (
  id: string,
  status: "complete" | "errored",
  error?: string
) => {
  await flushOutbox(bg());
  const run = runs(id).find((row) => row.state === "sent");
  await bg().write((ctx) =>
    completeRun(ctx, {
      instanceId: run?.instanceId as string,
      status,
      ...(error ? { error } : {}),
    })
  );
  return run;
};

describe("a card's run", () => {
  test("starts a reset card over as it is sent, and Refresh details is limited", async () => {
    const [row] = [
      doc("cards", {
        userId: TEAK_USER,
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
    await world.put("cards", [row]);
    const id = row._id;
    const refresh = await app("cards:reprocessCard", { cardId: id });
    expect(refresh.body).toEqual({
      status: "queued",
      cardId: id,
      requestedAt: expect.any(Number),
    });
    expect(runs(id)).toMatchObject([
      { params: { cardId: id, rev: 2, refresh: true }, reset: true },
    ]);
    // The card keeps what it has until the run is sent.
    expect(card(id)?.aiTags).toEqual(["dessert"]);

    await flushOutbox(bg());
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

    const again = await app("cards:reprocessCard", { cardId: id });
    expect(again.body).toMatchObject({
      status: "refused",
      code: "RATE_LIMITED",
      message: "This card is already refreshing. Try again in a minute.",
      retryAt: expect.any(Number),
    });
    await app("cards:updateCardField", { cardId: id, field: "delete" });
    expect(
      (await app("cards:reprocessCard", { cardId: id })).body
    ).toMatchObject({ status: "refused", code: "CONFLICT" });
  });

  test("Refresh details from the API queues a reset run, limited as the app's is", async () => {
    const id = await createCard({ content: "A note", type: "text" });
    const refresh = () =>
      writeV1(world, "refreshCard", { params: { cardId: id } });
    const queued = await refresh();
    expect(queued.status).toBe(202);
    expect(queued.body).toEqual({
      cardId: id,
      requestedAt: expect.any(Number),
      status: "queued",
    });
    expect(runs(id).at(-1)).toMatchObject({
      params: { rev: 2, refresh: true },
      reset: true,
    });
    const limited = await refresh();
    expect(limited.status).toBe(429);
    expect(limited.body).toMatchObject({ code: "RATE_LIMITED" });
    expect(limited.headers.get("Retry-After")).toBeTruthy();
    const missing = await writeV1(world, "refreshCard", {
      params: { cardId: "k0000000000000000000000000000zzz" },
    });
    expect(missing.status).toBe(404);
  });

  test("fails a dead run's unfinished stages, and still gives a link its saved copy", async () => {
    const id = await createCard({
      content: "https://example.com/post",
      type: "link",
    });
    await endRun(id, "errored", "boom");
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
  });

  test("gives a page the extension sent during a run its own archive run", async () => {
    const id = await createCard({
      content: "https://example.com/post",
      type: "link",
    });
    await flushOutbox(bg());
    await bg().write((ctx) =>
      ctx.docs.patch(vault.cards, id, {
        pendingPageSnapshotKey: `${PREFIX}/${id}/page-snapshot/s.html`,
        pendingPageSnapshotAt: now,
      })
    );
    await endRun(id, "complete");
    expect(card(id)?.processingRev).toBe(2);
    expect(runs(id).at(-1)).toMatchObject({
      params: { archiveOnly: true, rev: 2 },
    });
  });
});

describe("filing by folder rules", () => {
  test("files a card when its AI tags are in, adding the folder's tags", async () => {
    const folderId = await createFolder({
      name: "Kitchen",
      autoFileQuery: "tag:recipes",
      autoTags: ["kitchen"],
    });
    const id = await createCard({ content: "Lemon curd", type: "text" });
    const guard = { cardId: id, rev: 1 };
    await mutate(
      "workflows/aiMetadata/mutations:updateCardAI",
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
    // Taken out by hand, it stays out when AI writes again.
    await app("folders:setCardFolders", { cardId: id, folderIds: [] });
    await mutate(
      "workflows/aiMetadata/mutations:updateCardAI",
      { cardId: id, aiTags: ["recipes", "lemon"] },
      guard
    );
    expect(card(id)?.folderIds).toBeUndefined();
  });

  test("files a card whose run ended without AI tags, not one AI still owes", async () => {
    const folderId = await createFolder({
      name: "Later",
      autoFileQuery: "tag:later",
    });
    const failed = await createCard({ content: "One", tags: ["later"] });
    const waiting = await createCard({ content: "Two", tags: ["later"] });
    await mutate(
      "ai/mutations:updateCardProcessing",
      {
        cardId: failed,
        processingStatus: { metadata: { status: "failed", error: "ai" } },
      },
      { cardId: failed, rev: 1 }
    );
    await endRun(failed, "complete");
    await endRun(waiting, "complete");
    expect(card(failed)?.folderIds).toEqual([folderId]);
    expect(card(waiting)?.folderIds).toBeUndefined();
  });
});

describe("Refresh details' media links", () => {
  test("signs a fresh link to an object the card shows, and refuses others", async () => {
    const thumbnail = `${PREFIX}/k1/thumbnail/a.webp`;
    const [own, other] = [
      doc("cards", {
        userId: TEAK_USER,
        type: "image",
        content: "",
        createdAt: 1,
        updatedAt: 1,
        thumbnailKey: thumbnail,
      }),
      doc("cards", {
        userId: OTHER_USER,
        type: "image",
        content: "",
        createdAt: 1,
        updatedAt: 1,
        thumbnailKey: thumbnail,
      }),
    ];
    await world.put("cards", [own, other]);
    const refresh = (cardId: string, key: string, rendition?: string) =>
      app("cards:refreshCardMediaUrl", {
        cardId,
        key,
        ...(rendition ? { rendition } : {}),
      });
    const signed = await refresh(own._id, thumbnail);
    expect(signed.status).toBe(200);
    expect(signed.body.url).toStartWith(`${world.env.FILES_BASE}/${thumbnail}`);
    const grid = await refresh(own._id, thumbnail, "grid");
    expect(grid.body.url).toContain("/grid/");
    expect((await refresh(own._id, `${PREFIX}/k1/other.webp`)).status).toBe(
      500
    );
    expect((await refresh(other._id, thumbnail)).status).toBe(500);
  });
});

describe("the AI backfill", () => {
  const putWaiting = async (fields: Record<string, unknown> = {}) => {
    const row = doc("cards", {
      userId: TEAK_USER,
      type: "text",
      content: "Waiting for AI",
      createdAt: now - 10 * 60 * 1000,
      updatedAt: 1,
      processingRev: 3,
      aiPending: true,
      ...fields,
    });
    await world.put("cards", [row]);
    return row._id;
  };

  test("claims cards AI never reached, queues them, and gives back the claim when queueing fails", async () => {
    const id = await putWaiting();
    await putWaiting({ createdAt: now - 60 * 1000 });
    const queued: { cards: unknown; vault: string }[] = [];
    const core = fakeCore((vaultName, cards) => {
      queued.push({ cards, vault: vaultName });
      return Promise.resolve();
    });
    expect(await runAiBackfill(bg({ CORE_BACKGROUND: core }))).toBe(1);
    expect(queued).toEqual([
      { cards: [{ cardId: id, rev: 3 }], vault: TEAK_USER },
    ]);
    expect(card(id)?.aiBackfillAttempts).toBe(1);

    const down = fakeCore(() => Promise.reject(new Error("queue down")));
    await expect(runAiBackfill(bg({ CORE_BACKGROUND: down }))).rejects.toThrow(
      "queue down"
    );
    expect(card(id)?.aiBackfillAttempts).toBe(1);
    expect(
      await runAiBackfill(
        bg({ CORE_BACKGROUND: core, TEAK_API_SERVES_WRITES: "" })
      )
    ).toBe(0);
  });

  test("gives up on a card after a day of attempts", async () => {
    const id = await putWaiting({ aiBackfillAttempts: 4 });
    expect(await mutate("ai/backfill:claimAiBackfillCards", {})).toEqual({
      cards: [],
      exhausted: 1,
    });
    expect(card(id)).toMatchObject({
      aiTags: [],
      processingStatus: {
        metadata: { status: "failed", error: "ai_backfill_exhausted" },
      },
    });
    expect(card(id)?.aiPending).toBeUndefined();
    const other = await putWaiting({ aiBackfillAttempts: 2 });
    await mutate("ai/backfill:releaseAiBackfillCards", { cardIds: [other] });
    expect(card(other)?.aiBackfillAttempts).toBe(1);
  });
});
