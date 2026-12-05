import { beforeEach, describe, expect, test } from "bun:test";
import {
  GUARDED_WORKFLOW_RPC_FUNCTIONS,
  WORKFLOW_RPC_FUNCTIONS,
} from "@teak/convex/workflows/rpcAllowlist";
import {
  type DispatchItem,
  filesSuccessEnvelope,
  WORKFLOW_INSTANCE_MISSING,
} from "@teak/files-protocol";
import { convexToJson } from "convex/values";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Env } from "../env";
import { registerAccount } from "../router/accounts";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents, writeApp } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { insertDispatch } from "../writes/outbox";
import { VaultDocs } from "../writes/store";
import { nextAlarmJobAt } from "./alarm";
import { type BackgroundEnv, backgroundContext } from "./context";
import type { CoreBackground, RunEnding } from "./core";
import {
  completeRun,
  flushOutbox,
  nextDispatchAt,
  reconcileStaleRuns,
} from "./dispatch";
import { EMBEDDING_ALARM_JOB } from "./embeddings";
import { type GatewayFunctions, gateway, serveGateway } from "./gateway";
import { GATEWAY_FUNCTIONS } from "./registry";
import { dueVaultSweeps, startVaultSweep } from "./sweeps";
import { runVaultSweeps } from "./vaultSweeps";

// The background frame in a test vault: the workflow gateway, the outbox
// dispatcher, the embedding ledger's job and the cron sweeps, with the Core
// Worker faked at its two doors (the signed ops behind `CORE`, the
// `TeakApiBackground` entrypoint behind `CORE_BACKGROUND`).

let world: Scenario;
let now: number;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  // A little ahead of the writes the tests make, so their rows are due.
  now = Date.now() + 5000;
});

/** A Core Worker that records what teak-api handed it. */
const fakeCore = (
  answer: (items: DispatchItem[]) => { error?: string; ok: boolean }[] = (
    items
  ) => items.map(() => ({ ok: true })),
  endings: RunEnding[] = []
) => {
  const sent: DispatchItem[][] = [];
  const background: CoreBackground = {
    aiBackfill: () => Promise.resolve(),
    dispatch: (vault, items) => {
      expect(vault).toBe(TEAK_USER);
      sent.push(items);
      return Promise.resolve({
        results: answer(items).map((result, index) => ({ ...result, index })),
      });
    },
    endings: () => Promise.resolve(endings),
    events: () => Promise.resolve({ results: [] }),
    listVaultObjects: () => Promise.resolve({ cursor: null, objects: [] }),
  };
  return { background, sent };
};

/** Signed ops answered by `answer`, by op name. */
const fakeOps = (answer: (op: string, params: any) => unknown) => {
  const calls: { op: string; params: any }[] = [];
  const fetcher = {
    fetch: (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ op: body.op, params: body.params });
      return Promise.resolve(
        Response.json(
          filesSuccessEnvelope("test", answer(body.op, body.params))
        )
      );
    },
  } as unknown as Fetcher;
  return { calls, fetcher };
};

const bg = (env: Partial<BackgroundEnv> = {}) =>
  backgroundContext(
    world.writeStores,
    { ...world.env, TEAK_API_SERVES_WRITES: "true", ...env },
    TEAK_USER,
    () => now
  );

const createCard = async (args: Record<string, unknown>) => {
  const answer = await writeApp(world, "cards:createCard", args);
  expect(answer.status).toBe(200);
  return answer.body as string;
};

const outbox = () => documents(world, vault.workflowDispatches);

describe("workflow gateway", () => {
  const functions: GatewayFunctions = {
    "test:read": gateway.query(
      z.strictObject({ id: z.string() }),
      (ctx, { id }) => ctx.docs.get(vault.cards, id)
    ),
    "test:title": gateway.mutation(
      z.strictObject({ id: z.string(), title: z.string() }),
      (ctx, { id, title }) => {
        ctx.docs.patch(vault.cards, id, { metadataTitle: title });
        return null;
      },
      { guarded: true }
    ),
    "test:boom": gateway.mutation(z.strictObject({}), () => {
      throw new Error("boom");
    }),
  };
  const call = (payload: unknown) =>
    serveGateway(functions, { background: bg(), write: bg().write }, payload);

  test("runs a guarded write only on the run's revision", async () => {
    const id = await createCard({ content: "Hello", type: "text" });
    const rev = documents(world, vault.cards)[0]?.processingRev as number;
    const args = convexToJson({ id, title: "New" });
    expect(await call({ args, kind: "mutation", name: "test:title" })).toEqual({
      error: { message: "test:title needs the run's guard" },
      ok: false,
    });
    const stale = await call({
      args,
      guard: { cardId: id, rev: rev + 1 },
      kind: "mutation",
      name: "test:title",
    });
    expect(stale).toMatchObject({
      error: { code: "stale_processing_revision" },
      ok: false,
    });
    const missing = await call({
      args,
      guard: { cardId: "k_missing", rev },
      kind: "mutation",
      name: "test:title",
    });
    expect(missing).toMatchObject({
      error: { code: "card_missing" },
      ok: false,
    });
    expect(
      await call({
        args,
        guard: { cardId: id, rev },
        kind: "mutation",
        name: "test:title",
      })
    ).toEqual({ ok: true, value: null });
    expect(documents(world, vault.cards)[0]?.metadataTitle).toBe("New");
  });

  test("applies none of a batch whose op fails, and names the op", async () => {
    const id = await createCard({ content: "Hello", type: "text" });
    const rev = documents(world, vault.cards)[0]?.processingRev as number;
    const answer = await call({
      guard: { cardId: id, rev },
      kind: "batch",
      ops: [
        {
          args: convexToJson({ id, title: "Lost" }),
          kind: "mutation",
          name: "test:title",
        },
        { args: {}, kind: "mutation", name: "test:boom" },
      ],
    });
    expect(answer).toMatchObject({
      error: { index: 1, message: "boom" },
      ok: false,
    });
    expect(documents(world, vault.cards)[0]?.metadataTitle).toBeUndefined();
  });

  test("refuses unknown functions and bad arguments", async () => {
    expect(
      await call({ args: {}, kind: "query", name: "nope:nope" })
    ).toMatchObject({
      ok: false,
    });
    expect(
      await call({ args: { id: 1 }, kind: "query", name: "test:read" })
    ).toMatchObject({
      error: { message: expect.stringContaining("ArgumentValidationError") },
      ok: false,
    });
  });

  test("serves only functions Convex's gateway allows, guarded as Convex guards", () => {
    for (const name of Object.keys(GATEWAY_FUNCTIONS)) {
      expect(WORKFLOW_RPC_FUNCTIONS.has(name)).toBe(true);
    }
    for (const [name, fn] of Object.entries(GATEWAY_FUNCTIONS)) {
      if (fn.kind === "mutation" && GUARDED_WORKFLOW_RPC_FUNCTIONS.has(name)) {
        expect(fn.guarded).toBeTruthy();
      }
    }
  });
});

describe("outbox dispatcher", () => {
  test("starts a saved card's run and settles it when the run reports", async () => {
    const id = await createCard({
      content: "https://example.com",
      type: "link",
    });
    const core = fakeCore();
    await flushOutbox(bg({ CORE_BACKGROUND: core.background }));
    const workflowItems = core.sent
      .flat()
      .filter((item) => item.type === "workflow");
    expect(workflowItems).toHaveLength(1);
    expect(workflowItems[0]).toMatchObject({
      params: { cardId: id },
      workflow: "card-processing",
    });
    const row = outbox().find((entry) => entry.kind === "cardProcessing");
    expect(row?.state).toBe("sent");
    await bg().write((ctx) =>
      completeRun(ctx, {
        instanceId: row?.instanceId as string,
        status: "complete",
      })
    );
    expect(outbox().find((entry) => entry._id === row?._id)?.state).toBe(
      "done"
    );
  });

  test("drops analytics events where capture is off, sends them where on", async () => {
    await createCard({ content: "Hello", type: "text" });
    const off = fakeCore();
    await flushOutbox(bg({ CORE_BACKGROUND: off.background }));
    expect(
      off.sent.flat().some((item) => item.type === "analytics-event")
    ).toBe(false);
    expect(outbox().some((row) => row.kind === "analyticsEvent")).toBe(false);
    await createCard({ content: "Again", type: "text" });
    const on = fakeCore();
    await flushOutbox(
      bg({ CORE_BACKGROUND: on.background, POSTHOG_PROJECT_TOKEN: "phc_test" })
    );
    expect(on.sent.flat().some((item) => item.type === "analytics-event")).toBe(
      true
    );
  });

  test("puts a refused run back with a backoff", async () => {
    await createCard({ content: "https://example.com", type: "link" });
    const core = fakeCore((items) =>
      items.map(() => ({ error: "busy", ok: false }))
    );
    await flushOutbox(bg({ CORE_BACKGROUND: core.background }));
    const row = outbox().find((entry) => entry.kind === "cardProcessing");
    expect(row).toMatchObject({ attempts: 1, error: "busy", state: "pending" });
    expect(row?.notBefore).toBe(now + 30_000);
    const due = nextDispatchAt({
      docs: new VaultDocs(world.writeStores.vault),
    });
    expect(due).toBe(now + 30_000);
  });

  test("never starts a run a newer save replaced", async () => {
    const id = await createCard({
      content: "https://example.com",
      type: "link",
    });
    await bg().write((ctx) => {
      ctx.docs.patch(vault.cards, id, { processingRev: 99 });
    });
    const core = fakeCore();
    await flushOutbox(bg({ CORE_BACKGROUND: core.background }));
    expect(core.sent.flat().some((item) => item.type === "workflow")).toBe(
      false
    );
    expect(outbox().find((row) => row.kind === "cardProcessing")).toMatchObject(
      {
        error: "superseded",
        state: "done",
      }
    );
  });

  test("looks up silent runs, and resends one Workflows lost", async () => {
    await createCard({ content: "https://example.com", type: "link" });
    await flushOutbox(bg({ CORE_BACKGROUND: fakeCore().background }));
    const row = outbox().find((entry) => entry.kind === "cardProcessing");
    now += 2 * 60 * 60 * 1000;
    const lost = fakeCore(undefined, [
      {
        error: WORKFLOW_INSTANCE_MISSING,
        instanceId: row?.instanceId as string,
        status: "errored",
      },
    ]);
    await reconcileStaleRuns(bg({ CORE_BACKGROUND: lost.background }));
    expect(outbox().find((entry) => entry._id === row?._id)).toMatchObject({
      error: WORKFLOW_INSTANCE_MISSING,
      state: "pending",
    });
  });

  test("runs teak-api's own kinds itself", async () => {
    const ops = fakeOps(() => ({ purged: 1 }));
    await bg().write((ctx) =>
      insertDispatch(ctx, {
        key: "purgeEdgeIdentity",
        keys: ["token:abc"],
        kind: "purgeEdgeIdentity",
      })
    );
    await flushOutbox(
      bg({ CORE: ops.fetcher, CORE_BACKGROUND: fakeCore().background })
    );
    expect(ops.calls).toEqual([
      { op: "purge-edge-identity", params: { keys: ["token:abc"] } },
    ]);
    expect(
      outbox().find((row) => row.kind === "purgeEdgeIdentity")?.state
    ).toBe("done");
  });
  test("retries a call whose execution was cut off", async () => {
    await bg().write((ctx) =>
      insertDispatch(ctx, {
        key: "purgeEdgeIdentity",
        keys: ["token:abc"],
        kind: "purgeEdgeIdentity",
      })
    );
    const id = outbox()[0]?._id as string;
    // Claimed and sent, then the vault was evicted before it settled.
    await bg().write((ctx) => {
      ctx.docs.patch(vault.workflowDispatches, id, {
        attempts: 1,
        sentAt: now - 11 * 60 * 1000,
        state: "sent",
      });
    });
    expect(
      nextDispatchAt({ docs: new VaultDocs(world.writeStores.vault) })
    ).toBe(now - 60 * 1000);
    const ops = fakeOps(() => ({ purged: 1 }));
    await flushOutbox(
      bg({ CORE: ops.fetcher, CORE_BACKGROUND: fakeCore().background })
    );
    expect(outbox().find((row) => row._id === id)).toMatchObject({
      error: "interrupted",
      state: "pending",
    });
    now += 31_000;
    await flushOutbox(
      bg({ CORE: ops.fetcher, CORE_BACKGROUND: fakeCore().background })
    );
    expect(ops.calls).toHaveLength(1);
    expect(outbox().find((row) => row._id === id)?.state).toBe("done");
  });
});

describe("embeddings", () => {
  test("embeds a due card once, and skips unchanged text", async () => {
    const id = await createCard({ content: "Teak keeps ideas", type: "text" });
    const ops = fakeOps(() => ({ upserted: 1 }));
    const env = { CORE: ops.fetcher };
    now += 31_000;
    expect(
      nextAlarmJobAt({
        docs: new VaultDocs(world.writeStores.vault),
        env: { ...world.env, ...env },
        now,
        vault: world.writeStores.vault,
      })
    ).not.toBeNull();
    await EMBEDDING_ALARM_JOB.run(bg(env));
    expect(ops.calls.map((call) => call.op)).toEqual(["embed-upsert"]);
    expect(ops.calls[0]?.params.items[0]).toMatchObject({ id, type: "text" });
    const row = documents(world, vault.cardEmbeddings)[0];
    expect(row).toMatchObject({ cardId: id, shard: 0 });
    expect(row?.dueAt).toBeUndefined();
    expect(row?.hash).toBeString();
    await bg().write((ctx) =>
      ctx.docs.patch(vault.cardEmbeddings, row?._id as string, { dueAt: now })
    );
    await EMBEDDING_ALARM_JOB.run(bg(env));
    expect(ops.calls).toHaveLength(1);
  });

  test("backs off a failed embed", async () => {
    await createCard({ content: "Teak keeps ideas", type: "text" });
    const failing = {
      fetch: async () =>
        Response.json(
          {
            error: {
              code: "RATE_LIMITED",
              message: "slow",
              requestId: "x",
              retryable: true,
            },
            ok: false,
          },
          { status: 429 }
        ),
    } as unknown as Fetcher;
    now += 31_000;
    await EMBEDDING_ALARM_JOB.run(bg({ CORE: failing }));
    const row = documents(world, vault.cardEmbeddings)[0];
    expect(row?.attempts).toBe(1);
    expect(row?.dueAt).toBe(now + 60_000);
  });

  test("deletes a vector written for a card deleted mid-upsert", async () => {
    const id = await createCard({ content: "Short lived", type: "text" });
    now += 31_000;
    const ops = fakeOps((op) => {
      if (op === "embed-upsert") {
        // The card goes while its first vector is written.
        world.writeStores.vault.run(
          sql`DELETE FROM card_embeddings WHERE card_id = ${id}`
        );
        world.writeStores.vault.run(sql`DELETE FROM cards WHERE id = ${id}`);
      }
      return { deleted: 1 };
    });
    await EMBEDDING_ALARM_JOB.run(bg({ CORE: ops.fetcher }));
    expect(documents(world, vault.cardEmbeddings)).toEqual([]);
    expect(ops.calls.map((call) => call.op)).toEqual([
      "embed-upsert",
      "vector-delete",
    ]);
    expect(ops.calls[1]?.params).toEqual({ ids: [id], shard: 0 });
  });

  test("deletes a deleted card's vector", async () => {
    await world.put("cardEmbeddings", [
      doc("cardEmbeddings", {
        cardId: "k_gone",
        pendingVectorDeleteAt: now,
        shard: 0,
        userId: TEAK_USER,
      }),
    ]);
    const ops = fakeOps(() => ({ deleted: 1 }));
    await EMBEDDING_ALARM_JOB.run(bg({ CORE: ops.fetcher }));
    expect(ops.calls).toEqual([
      { op: "vector-delete", params: { ids: ["k_gone"], shard: 0 } },
    ]);
    expect(documents(world, vault.cardEmbeddings)).toHaveLength(0);
  });
});

describe("sweeps", () => {
  test("picks each tick's tasks by schedule", () => {
    expect(dueVaultSweeps(Date.UTC(2026, 11, 7, 4, 0))).toEqual(
      expect.arrayContaining(["sweepVectorLedger"])
    );
    expect(dueVaultSweeps(Date.UTC(2026, 11, 8, 2, 0, 30))).toContain(
      "cleanupOldDeletedCards"
    );
    expect(dueVaultSweeps(Date.UTC(2026, 11, 8, 5, 15))).toEqual([
      "cleanupExpiredFolderRuleRuns",
    ]);
  });

  test("fans out to the accounts on teak-api alone while writes are off", async () => {
    const sent: unknown[] = [];
    const sweeps = {
      sendBatch: (messages: { body: unknown }[]) => {
        sent.push(...messages.map((message) => message.body));
        return Promise.resolve();
      },
    };
    const sweepEnv = { GLOBAL_DB: world.d1, SWEEPS: sweeps } as unknown as Env;
    await startVaultSweep(sweepEnv, ["cleanupOldDeletedCards"]);
    expect(sent).toEqual([]);
    await registerAccount(world.d1, {
      backend: "convex",
      teakUserId: "teak_someone",
      workosUserId: null,
    });
    await registerAccount(world.d1, {
      backend: "cloudflare",
      teakUserId: TEAK_USER,
      workosUserId: null,
    });
    await startVaultSweep(sweepEnv, ["cleanupOldDeletedCards"]);
    expect(sent).toMatchObject([
      { tasks: ["cleanupOldDeletedCards"], teakUserId: TEAK_USER },
    ]);
  });

  test("deletes cards Trash kept past its retention", async () => {
    const old = await createCard({ content: "Old", type: "text" });
    const recent = await createCard({ content: "Recent", type: "text" });
    await bg().write((ctx) => {
      ctx.docs.patch(vault.cards, old, {
        deletedAt: now - 31 * 86_400_000,
        isDeleted: true,
      });
      ctx.docs.patch(vault.cards, recent, { deletedAt: now, isDeleted: true });
    });
    expect(
      await runVaultSweeps(bg(), ["cleanupOldDeletedCards", "unknown"])
    ).toEqual({
      failed: ["unknown"],
    });
    expect(documents(world, vault.cards).map((card) => card._id)).toEqual([
      recent,
    ]);
    expect(
      outbox().some(
        (row) => row.kind === "deleteObjects" || row.kind === "cardProcessing"
      )
    ).toBe(true);
  });

  test("clears expired search caches", async () => {
    await world.put("semanticSearchResults", [
      doc("semanticSearchResults", {
        createdAt: 1,
        expiresAt: now - 1,
        key: "a",
        ranking: [],
        userId: TEAK_USER,
      }),
      doc("semanticSearchResults", {
        createdAt: 1,
        expiresAt: now + 60_000,
        key: "b",
        ranking: [],
        userId: TEAK_USER,
      }),
    ]);
    await runVaultSweeps(bg(), ["cleanupSemanticSearchCache"]);
    expect(
      documents(world, vault.semanticSearchResults).map((row) => row.key)
    ).toEqual(["b"]);
  });
});
