import { WORKFLOW_INSTANCE_MISSING } from "@teak/shared/files/cardProcessing";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Cron, Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { filesSuccessEnvelope } from "../../protocol";
import { PendingCleanupFailed } from "../../queues/r2Events";
import { GlobalDatabase, Vaults } from "../../services";
import { failed, until } from "../../test/effects";
import type { Env } from "../env";
import { capturePostHog, fakeCoreBindings } from "../test/coreBindings";
import { coreOps } from "../test/coreOps";
import { fakeD1, migratedGlobalDb } from "../test/storage";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { asUser, documents } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { vaultRun } from "../vault/vaultSql";
import type { WriteContext } from "../writes/context";
import {
  insertDispatch,
  queueBackendEvent,
  queueVaultTask,
} from "../writes/outbox";
import { VaultDocs } from "../writes/store";
import { nextAlarmJobAt } from "./alarm";
import { type BackgroundEnv, backgroundContext } from "./context";
import type { CoreOps } from "./core";
import {
  completeRun,
  nextDispatchAt,
  outboxFlush,
  staleRunsReconcile,
} from "./dispatch";
import { EMBEDDING_ALARM_JOB } from "./embeddings";
import {
  CRON_JOBS,
  cleanUpIdempotencyKeys,
  cronOf,
  dueVaultSweeps,
  resumeVaultSweep,
  runCrons,
  runVaultSweep,
  VAULT_SWEEP_SCHEDULE,
} from "./sweeps";
import { guarded } from "./vaultCall";
import { vaultSweeps } from "./vaultSweeps";

/** Vaults that answer each sweep with `answer`, recording who was asked. */
const sweptVaults = (
  answer: (teakUserId: string, call: number) => { failed: string[] } = () => ({
    failed: [],
  })
) => {
  const swept: { tasks: string[]; teakUserId: string }[] = [];
  const runSweeps = (teakUserId: string, tasks: string[]) =>
    Effect.runPromise(
      Effect.sync(() => {
        swept.push({ tasks, teakUserId });
        return answer(teakUserId, swept.length);
      })
    );
  const namespace = {
    getByName: () => ({ runSweeps }),
  } as unknown as Env["USER_VAULT"];
  return { namespace, swept };
};

const cronLayer = (vaults = sweptVaults()) =>
  Layer.mergeAll(
    GlobalDatabase.layer(world.d1 as unknown as Env["GLOBAL_DB"]),
    Vaults.layer(vaults.namespace)
  );

// The background frame in a test vault: a run's calls, the outbox
// dispatcher, the embedding ledger's job and the cron sweeps, with the
// Worker faked at its bindings (the ops behind `CORE`; the Workflows, queues
// and PostHog its background calls reach, test/coreBindings.ts).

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

/** Signed ops answered by `answer`, by op name. */
const fakeOps = (answer: (op: string, params: any) => unknown) => {
  const calls: { op: string; params: any }[] = [];
  const fetcher = coreOps({
    fetch: (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ op: body.op, params: body.params });
      return Promise.resolve(
        Response.json(
          filesSuccessEnvelope("test", answer(body.op, body.params))
        )
      );
    },
  });
  return { calls, fetcher };
};

const bg = (env: Partial<BackgroundEnv> = {}) =>
  backgroundContext(
    world.writeStores,
    { ...world.env, ...env },
    TEAK_USER,
    () => now
  );

const createCard = Effect.fnUntraced(function* (args: Record<string, unknown>) {
  const answer = yield* asUser(world, "createCard", { body: args });
  expect(answer.status).toBe(200);
  return answer.body.cardId as string;
});

const outbox = () => documents(world, vault.workflowDispatches);

describe("a run's calls into the vault", () => {
  const settledCalls: string[] = [];
  const callWith = (guard?: { cardId: string; rev: number }) => ({
    bg: bg(),
    ...(guard ? { guard } : {}),
    settled: Effect.sync(() => {
      settledCalls.push("settled");
    }),
  });

  it.live(
    "refuses a guarded write without its guard, or on a stale revision, and settles either way",
    () =>
      Effect.gen(function* () {
        const id = yield* createCard({ content: "Hello", cardType: "text" });
        settledCalls.length = 0;
        const title = (ctx: WriteContext) =>
          Effect.as(
            ctx.docs.patch(vault.cards, id, { metadataTitle: "New" }),
            true
          );
        expect(
          yield* failed(Effect.promise(() => guarded(callWith(), title)))
        ).toMatchObject({
          message: "This call needs the run's guard",
          name: "VaultCallError",
        });
        expect(
          yield* failed(
            Effect.promise(() =>
              guarded(callWith({ cardId: id, rev: 99 }), title)
            )
          )
        ).toMatchObject({ code: "stale_processing_revision" });
        expect(
          yield* Effect.promise(() =>
            guarded(callWith({ cardId: id, rev: 1 }), title)
          )
        ).toBe(true);
        expect(settledCalls).toHaveLength(3);
        expect(
          documents(world, vault.cards).find((row) => row.id === id)
        ).toMatchObject({ metadataTitle: "New" });
      })
  );
});

describe("outbox dispatcher", () => {
  it.live(
    "drops analytics events where capture is off, sends them where on",
    () =>
      Effect.gen(function* () {
        yield* createCard({ content: "Hello", cardType: "text" });
        const posthog = capturePostHog();
        yield* Effect.gen(function* () {
          yield* outboxFlush(bg(fakeCoreBindings().env));
          expect(posthog.events).toEqual([]);
          expect(outbox().some((row) => row.kind === "analyticsEvent")).toBe(
            false
          );
          yield* createCard({ content: "Again", cardType: "text" });
          yield* outboxFlush(
            bg({ ...fakeCoreBindings().env, POSTHOG_PROJECT_TOKEN: "phc_test" })
          );
          expect(posthog.events).toContain("card_created");
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              posthog.restore();
            })
          )
        );
      })
  );

  it.live("puts a refused deletion back while PostHog has yet to answer", () =>
    Effect.gen(function* () {
      const answered = yield* Deferred.make<Response>();
      const originalFetch = globalThis.fetch;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          globalThis.fetch = originalFetch;
        })
      );
      globalThis.fetch = (() =>
        Effect.runPromise(Deferred.await(answered))) as unknown as typeof fetch;
      yield* createCard({ content: "Hello", cardType: "text" });
      yield* bg().writing((ctx) =>
        insertDispatch(ctx, {
          key: "deleteObjects",
          keys: ["users/teak_u1/cards/c1/a.png"],
          kind: "deleteObjects",
        })
      );
      const refusing = {
        ...fakeCoreBindings().env,
        OBJECT_DELETIONS: undefined,
        POSTHOG_PROJECT_TOKEN: "phc_test",
      };
      const flushing = yield* Effect.forkChild(outboxFlush(bg(refusing)));
      const deletion = () =>
        outbox().find((entry) => entry.kind === "deleteObjects");
      yield* until(
        () => deletion()?.state === "pending" && deletion()?.attempts === 1
      );
      expect(flushing.pollUnsafe()).toBeUndefined();

      yield* Deferred.succeed(answered, new Response("{}"));
      yield* Fiber.join(flushing);
      expect(deletion()).toMatchObject({
        attempts: 1,
        error: "queue_missing",
        state: "pending",
      });
    })
  );

  it.live("records a refused deletion though the vault failed meanwhile", () =>
    Effect.gen(function* () {
      const posthog = capturePostHog();
      yield* Effect.addFinalizer(() => Effect.sync(posthog.restore));
      yield* createCard({ content: "Hello", cardType: "text" });
      const working = bg();
      yield* working.writing((ctx) =>
        insertDispatch(ctx, {
          key: "deleteObjects",
          keys: ["users/teak_u1/cards/c1/a.png"],
          kind: "deleteObjects",
        })
      );
      const refusal = yield* Deferred.make<never, Error>();
      let asked = false;
      let down = true;
      const refuse = () => {
        asked = true;
        return Effect.runPromise(Deferred.await(refusal));
      };
      const context = bg({
        ...fakeCoreBindings().env,
        OBJECT_DELETIONS: {
          send: refuse,
          sendBatch: refuse,
        } as unknown as Queue<{ keys: string[] }>,
        POSTHOG_PROJECT_TOKEN: "phc_test",
      });
      const flushing = yield* Effect.forkChild(
        outboxFlush({
          ...context,
          writing: (work) =>
            asked && down
              ? Effect.die(new Error("the vault is down"))
              : context.writing(work),
        })
      );
      yield* until(() => asked && posthog.events.length > 0);
      yield* Effect.sleep("20 millis");
      expect(flushing.pollUnsafe()).toBeUndefined();

      down = false;
      yield* Deferred.fail(refusal, new Error("queue is down"));
      yield* Fiber.join(flushing);
      expect(
        outbox().find((entry) => entry.kind === "deleteObjects")
      ).toMatchObject({
        attempts: 1,
        error: "queue is down",
        state: "pending",
      });
    })
  );

  it.live("puts a refused run back with a backoff", () =>
    Effect.gen(function* () {
      yield* createCard({ content: "https://example.com", cardType: "link" });
      const core = fakeCoreBindings({ refuse: () => "busy" });
      yield* outboxFlush(bg(core.env));
      const row = outbox().find((entry) => entry.kind === "cardProcessing");
      expect(row).toMatchObject({
        attempts: 1,
        error: "busy",
        state: "pending",
      });
      expect(row?.notBefore).toBe(now + 30_000);
      const due = yield* nextDispatchAt({
        docs: new VaultDocs(world.writeStores.vault),
      });
      expect(due).toBe(now + 30_000);
    })
  );

  it.live("never starts a run a newer save replaced", () =>
    Effect.gen(function* () {
      const id = yield* createCard({
        content: "https://example.com",
        cardType: "link",
      });
      yield* bg().writing(
        Effect.fnUntraced(function* (ctx) {
          yield* ctx.docs.patch(vault.cards, id, { processingRev: 99 });
        })
      );
      const core = fakeCoreBindings();
      yield* outboxFlush(bg(core.env));
      expect(core.runs).toEqual([]);
      expect(
        outbox().find((row) => row.kind === "cardProcessing")
      ).toMatchObject({
        error: "superseded",
        state: "done",
      });
    })
  );

  it.live("looks up silent runs, and resends one Workflows lost", () =>
    Effect.gen(function* () {
      yield* createCard({ content: "https://example.com", cardType: "link" });
      yield* outboxFlush(bg(fakeCoreBindings().env));
      const row = outbox().find((entry) => entry.kind === "cardProcessing");
      now += 2 * 60 * 60 * 1000;
      yield* staleRunsReconcile(bg(fakeCoreBindings().env));
      expect(outbox().find((entry) => entry.id === row?.id)).toMatchObject({
        error: WORKFLOW_INSTANCE_MISSING,
        state: "pending",
      });
    })
  );

  const cardRun = () => outbox().find((row) => row.kind === "cardProcessing");

  it.live("runs a text card at once, without a workflow", () =>
    Effect.gen(function* () {
      const id = yield* createCard({ content: "Hello", cardType: "text" });
      const core = fakeCoreBindings();
      yield* outboxFlush(bg({ ...core.env, CORE: core.quickCore }));
      expect(core.runs).toEqual([]);
      expect(core.quickRuns).toEqual([
        {
          instanceId: `card-${id}-1`,
          params: {
            cardId: id as never,
            rev: 1,
            vault: TEAK_USER,
          },
        },
      ]);
      yield* bg().writing((ctx) =>
        completeRun(ctx, { instanceId: `card-${id}-1`, status: "complete" })
      );
      expect(cardRun()?.state).toBe("done");
    })
  );

  it.live("starts a workflow for what a quick run gave back", () =>
    Effect.gen(function* () {
      const id = yield* createCard({ content: "Hello", cardType: "text" });
      const core = fakeCoreBindings();
      const env = { ...core.env, CORE: core.quickCore };
      yield* outboxFlush(bg(env));
      yield* bg().writing((ctx) =>
        completeRun(ctx, {
          error: WORKFLOW_INSTANCE_MISSING,
          instanceId: `card-${id}-1`,
          status: "errored",
        })
      );
      yield* outboxFlush(bg(env));
      expect(core.quickRuns).toHaveLength(1);
      expect(core.runs).toEqual([
        {
          id: `card-${id}-1`,
          params: { cardId: id, rev: 1, vault: TEAK_USER },
          workflow: "card-processing",
        },
      ]);
    })
  );

  it.live("finds a quick run that was lost within two minutes", () =>
    Effect.gen(function* () {
      yield* createCard({ content: "Hello", cardType: "text" });
      const core = fakeCoreBindings();
      const env = { ...core.env, CORE: core.quickCore };
      yield* outboxFlush(bg(env));
      const due = yield* nextDispatchAt({
        docs: new VaultDocs(world.writeStores.vault),
      });
      expect(due).toBeLessThanOrEqual(now + 2 * 60 * 1000);
      now += 2 * 60 * 1000;
      yield* staleRunsReconcile(bg(env));
      yield* outboxFlush(bg(env));
      expect(core.runs).toHaveLength(1);
    })
  );

  it.live("starts a workflow when a quick run can't be handed over", () =>
    Effect.gen(function* () {
      yield* createCard({ content: "Hello", cardType: "text" });
      const core = fakeCoreBindings();
      const refusing = {
        runCard: () => {
          throw new Error("overloaded");
        },
      } as unknown as CoreOps;
      yield* outboxFlush(bg({ ...core.env, CORE: refusing }));
      expect(core.runs).toHaveLength(1);
      expect(cardRun()?.state).toBe("sent");
    })
  );

  it.live("keeps links on workflows, and most of a big batch", () =>
    Effect.gen(function* () {
      yield* createCard({ content: "https://example.com", cardType: "link" });
      for (let index = 0; index < 12; index += 1) {
        yield* createCard({ content: `Note ${index}`, cardType: "text" });
      }
      const core = fakeCoreBindings();
      yield* outboxFlush(bg({ ...core.env, CORE: core.quickCore }));
      expect(core.quickRuns).toHaveLength(10);
      expect(core.runs).toHaveLength(3);
    })
  );

  it.live("runs the backend's own kinds itself", () =>
    Effect.gen(function* () {
      const ops = fakeOps(() => ({ deleted: 1 }));
      yield* bg().writing((ctx) =>
        insertDispatch(ctx, {
          key: "purgeUserVectors",
          kind: "purgeUserVectors",
          params: { ids: ["k_embedded"], shard: 0 },
        })
      );
      yield* outboxFlush(bg({ CORE: ops.fetcher, ...fakeCoreBindings().env }));
      expect(ops.calls).toEqual([
        { op: "vector-delete", params: { ids: ["k_embedded"], shard: 0 } },
      ]);
      expect(
        outbox().find((row) => row.kind === "purgeUserVectors")?.state
      ).toBe("done");
    })
  );
  it.live("retries a call whose execution was cut off", () =>
    Effect.gen(function* () {
      yield* bg().writing((ctx) =>
        insertDispatch(ctx, {
          key: "purgeUserVectors",
          kind: "purgeUserVectors",
          params: { ids: ["k_embedded"], shard: 0 },
        })
      );
      const id = outbox()[0]?.id as string;
      yield* bg().writing(
        Effect.fnUntraced(function* (ctx) {
          yield* ctx.docs.patch(vault.workflowDispatches, id, {
            attempts: 1,
            sentAt: now - 11 * 60 * 1000,
            state: "sent",
          });
        })
      );
      expect(
        yield* nextDispatchAt({ docs: new VaultDocs(world.writeStores.vault) })
      ).toBe(now - 60 * 1000);
      const ops = fakeOps(() => ({ deleted: 1 }));
      yield* outboxFlush(bg({ CORE: ops.fetcher, ...fakeCoreBindings().env }));
      expect(outbox().find((row) => row.id === id)).toMatchObject({
        error: "interrupted",
        state: "pending",
      });
      now += 31_000;
      yield* outboxFlush(bg({ CORE: ops.fetcher, ...fakeCoreBindings().env }));
      expect(ops.calls).toHaveLength(1);
      expect(outbox().find((row) => row.id === id)?.state).toBe("done");
    })
  );
});

describe("vault tasks", () => {
  it.live("runs a queued task once, when it is due", () =>
    Effect.gen(function* () {
      const runAt = now + 60_000;
      yield* bg().writing(
        Effect.fnUntraced(function* (ctx) {
          yield* queueVaultTask(
            ctx,
            runAt - ctx.now,
            "folders.deleteFolderBatch",
            {
              folderId: "missing",
            }
          );
        })
      );
      expect(outbox()).toMatchObject([
        {
          kind: "vaultTask",
          notBefore: runAt,
          params: {
            args: { folderId: "missing" },
            name: "folders.deleteFolderBatch",
          },
          state: "pending",
        },
      ]);
      const core = fakeCoreBindings();
      yield* outboxFlush(bg(core.env));
      expect(outbox()).toHaveLength(1);
      now = runAt;
      yield* outboxFlush(bg(core.env));
      expect(outbox()).toEqual([]);
      expect(core.runs).toEqual([]);
    })
  );

  it.live("drops a task that throws without stopping the rest", () =>
    Effect.gen(function* () {
      yield* bg().writing(
        Effect.fnUntraced(function* (ctx) {
          yield* queueVaultTask(ctx, 0, "no.suchTask", {});
          yield* queueBackendEvent(ctx, "card_created", TEAK_USER, {
            card_type: "text",
            source: "test",
          });
        })
      );
      const posthog = capturePostHog();
      yield* Effect.gen(function* () {
        yield* outboxFlush(
          bg({ ...fakeCoreBindings().env, POSTHOG_PROJECT_TOKEN: "phc" })
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            posthog.restore();
          })
        )
      );
      expect(outbox()).toEqual([]);
      expect(posthog.events).toEqual(["card_created"]);
    })
  );
});

describe("embeddings", () => {
  it.live("embeds a due card once, and skips unchanged text", () =>
    Effect.gen(function* () {
      const id = yield* createCard({
        content: "Teak keeps ideas",
        cardType: "text",
      });
      const ops = fakeOps(() => ({ upserted: 1 }));
      const env = { CORE: ops.fetcher };
      now += 31_000;
      expect(
        yield* nextAlarmJobAt({
          docs: new VaultDocs(world.writeStores.vault),
          env: { ...world.env, ...env },
          now,
          vault: world.writeStores.vault,
        })
      ).not.toBeNull();
      yield* EMBEDDING_ALARM_JOB.run(bg(env));
      expect(ops.calls.map((call) => call.op)).toEqual(["embed-upsert"]);
      expect(ops.calls[0]?.params.items[0]).toMatchObject({ id, type: "text" });
      const row = documents(world, vault.cardEmbeddings)[0];
      expect(row).toMatchObject({ cardId: id, shard: 0 });
      expect(row?.dueAt).toBeUndefined();
      expect(row?.hash).toBeString();
      yield* bg().writing((ctx) =>
        ctx.docs.patch(vault.cardEmbeddings, row?.id as string, { dueAt: now })
      );
      yield* EMBEDDING_ALARM_JOB.run(bg(env));
      expect(ops.calls).toHaveLength(1);
    })
  );

  it.live("backs off a failed embed", () =>
    Effect.gen(function* () {
      yield* createCard({ content: "Teak keeps ideas", cardType: "text" });
      const failing = coreOps({
        fetch: () =>
          Promise.resolve(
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
            )
          ),
      });
      now += 31_000;
      yield* EMBEDDING_ALARM_JOB.run(bg({ CORE: failing }));
      const row = documents(world, vault.cardEmbeddings)[0];
      expect(row?.attempts).toBe(1);
      expect(row?.dueAt).toBe(now + 60_000);
    })
  );

  it.live("deletes a vector written for a card deleted mid-upsert", () =>
    Effect.gen(function* () {
      const id = yield* createCard({
        content: "Short lived",
        cardType: "text",
      });
      now += 31_000;
      const ops = fakeOps((op) => {
        if (op === "embed-upsert") {
          const { sql } = world.writeStores.vault;
          Effect.runSync(
            vaultRun(sql`DELETE FROM card_embeddings WHERE card_id = ${id}`)
          );
          Effect.runSync(vaultRun(sql`DELETE FROM cards WHERE id = ${id}`));
        }
        return { deleted: 1 };
      });
      yield* EMBEDDING_ALARM_JOB.run(bg({ CORE: ops.fetcher }));
      expect(documents(world, vault.cardEmbeddings)).toEqual([]);
      expect(ops.calls.map((call) => call.op)).toEqual([
        "embed-upsert",
        "vector-delete",
      ]);
      expect(ops.calls[1]?.params).toEqual({ ids: [id], shard: 0 });
    })
  );

  it.live("deletes a deleted card's vector", () =>
    Effect.gen(function* () {
      yield* world.put("cardEmbeddings", [
        doc("cardEmbeddings", {
          cardId: "k_gone",
          pendingVectorDeleteAt: now,
          shard: 0,
        }),
      ]);
      const ops = fakeOps(() => ({ deleted: 1 }));
      yield* EMBEDDING_ALARM_JOB.run(bg({ CORE: ops.fetcher }));
      expect(ops.calls).toEqual([
        { op: "vector-delete", params: { ids: ["k_gone"], shard: 0 } },
      ]);
      expect(documents(world, vault.cardEmbeddings)).toHaveLength(0);
    })
  );
});

const byUser = (a: { teakUserId: string }, b: { teakUserId: string }) =>
  a.teakUserId.localeCompare(b.teakUserId);

describe("sweeps", () => {
  it("picks each tick's tasks by schedule", () => {
    // Monday 2026-12-07 01:00: everything, weekly tasks included.
    expect(dueVaultSweeps(Date.UTC(2026, 11, 7, 1, 0))).toEqual(
      expect.arrayContaining([
        "backupVault",
        "cleanupOldDeletedCards",
        "sweepOrphanedObjects",
        "sweepVectorLedger",
        "workflowDispatchWatchdog",
      ])
    );
    const tuesday = dueVaultSweeps(Date.UTC(2026, 11, 8, 1, 0, 30));
    expect(tuesday).toContain("cleanupOldDeletedCards");
    expect(tuesday).not.toContain("sweepVectorLedger");
    expect(dueVaultSweeps(Date.UTC(2026, 11, 8, 7, 0)).sort()).toEqual([
      "aiMetadataBackfill",
      "cleanupAbandonedImportUploads",
      "cleanupExpiredFolderRuleRuns",
      "cleanupExpiredUploadSessions",
      "cleanupSemanticSearchCache",
      "retryFailedLinks",
      "sweepSavedLinks",
      "workflowDispatchWatchdog",
    ]);
    expect(dueVaultSweeps(Date.UTC(2026, 11, 8, 5, 45))).toEqual([]);
    expect(dueVaultSweeps(Date.UTC(2026, 11, 7, 4, 0))).toEqual([]);
  });

  it("every task shares four rounds a day, so each account is woken four times", () => {
    const rounds = Array.from({ length: 24 * 4 }, (_, quarter) => ({
      at: quarter * 15,
      tasks: dueVaultSweeps(Date.UTC(2026, 11, 7, 0, quarter * 15)),
    })).filter(({ tasks }) => tasks.length > 0);
    expect(rounds.map(({ at }) => at / 60)).toEqual([1, 7, 13, 19]);
    expect(rounds[0]?.tasks.length).toBe(16);
  });

  const sweepRuns = () =>
    GlobalDatabase.use(
      ({ sql }) =>
        sql<{
          done: number;
          enqueued: number;
          failed: number;
          finished_at: number | null;
        }>`SELECT enqueued, done, failed, finished_at FROM sweep_runs`
    );

  it("every account task falls on one of the sweep's ticks", () => {
    const sweep = CRON_JOBS.find((job) => job.name === "vault-sweep");
    const from = new Date(Date.UTC(2026, 11, 7));
    for (const due of Object.values(VAULT_SWEEP_SCHEDULE)) {
      const next = Cron.next(cronOf(due.cron), from);
      expect(Cron.match(cronOf(sweep?.schedule.cron ?? ""), next)).toBe(true);
    }
  });

  it("every job has its own name and falls on the trigger's quarter-hours", () => {
    expect(new Set(CRON_JOBS.map((job) => job.name)).size).toBe(
      CRON_JOBS.length
    );
    for (const job of CRON_JOBS) {
      const next = Cron.next(
        cronOf(job.schedule.cron),
        new Date(Date.UTC(2026, 11, 7))
      );
      expect(next.getUTCMinutes() % 15).toBe(0);
    }
  });

  it.live("runs the due tasks in every live account's vault", () =>
    Effect.gen(function* () {
      yield* world.put("users", [
        userDoc({
          teakUserId: "teak_gone",
          deletedAt: 1,
          workosUserId: "user_01TEAKAPIGONE",
        }),
        userDoc({
          teakUserId: "teak_zed",
          workosUserId: "user_01TEAKAPIZED",
        }),
      ]);
      const vaults = sweptVaults((teakUserId) => ({
        failed: teakUserId === "teak_zed" ? ["cleanupOldDeletedCards"] : [],
      }));
      yield* Effect.gen(function* () {
        yield* runVaultSweep(["cleanupOldDeletedCards"]);
        expect(vaults.swept.toSorted(byUser)).toEqual(
          [
            { tasks: ["cleanupOldDeletedCards"], teakUserId: TEAK_USER },
            { tasks: ["cleanupOldDeletedCards"], teakUserId: "teak_zed" },
          ].toSorted(byUser)
        );
        expect(yield* sweepRuns()).toEqual([
          {
            done: 1,
            enqueued: 2,
            failed: 1,
            finished_at: expect.any(Number) as unknown as number,
          },
        ]);
      }).pipe(Effect.provide(cronLayer(vaults)));
    })
  );

  it.live("tries an account again when its vault was reset mid-sweep", () =>
    Effect.gen(function* () {
      const vaults = sweptVaults((_user, call) => {
        if (call === 1) {
          throw new Error("Durable Object reset because its code was updated.");
        }
        return { failed: [] };
      });
      yield* Effect.gen(function* () {
        const sweep = yield* Effect.forkChild(
          runVaultSweep(["cleanupOldDeletedCards"])
        );
        // D1's own answers come in real time, so the clock moves in steps.
        while (vaults.swept.length < 2) {
          yield* TestClock.adjust("30 seconds");
          yield* Effect.promise(() => Bun.sleep(1));
        }
        yield* Fiber.join(sweep);
        expect(vaults.swept).toHaveLength(2);
        expect(yield* sweepRuns()).toMatchObject([{ done: 1, failed: 0 }]);
      }).pipe(
        Effect.provide(cronLayer(vaults)),
        Effect.provide(TestClock.layer())
      );
    })
  );

  it.live("carries on a sweep that was cut short, past the accounts done", () =>
    Effect.gen(function* () {
      yield* world.put("users", [
        userDoc({
          teakUserId: "zz_last",
          workosUserId: "user_01TEAKAPILAST",
        }),
      ]);
      const vaults = sweptVaults();
      const cutShort = (id: string, minutesAgo: number) =>
        GlobalDatabase.use(
          ({ sql }) =>
            sql`INSERT INTO sweep_runs ${sql.insert({
              done: 1,
              enqueued: 1,
              failed: 0,
              id,
              started_at: Date.now() - minutesAgo * 60_000,
              tasks: JSON.stringify(["cleanupOldDeletedCards"]),
            })}`
        );
      yield* Effect.gen(function* () {
        // One still running, and one the next round has already covered.
        yield* cutShort("running", 5);
        yield* cutShort("stale", 7 * 60);
        yield* resumeVaultSweep();
        expect(vaults.swept).toEqual([]);

        yield* cutShort("cut", 20);
        yield* resumeVaultSweep();
        expect(vaults.swept).toEqual([
          { tasks: ["cleanupOldDeletedCards"], teakUserId: "zz_last" },
        ]);
        yield* resumeVaultSweep();
        expect(vaults.swept).toHaveLength(1);
      }).pipe(Effect.provide(cronLayer(vaults)));
    })
  );

  it.live("runs the weekly pending-upload sweep once, on its tick", () =>
    Effect.gen(function* () {
      const uploads: number[] = [];
      const deps = {
        sweepStalePendingUploads: () => {
          uploads.push(1);
          return Effect.succeed({ complete: true, deleted: 0 });
        },
      };
      const ctx = { waitUntil: () => undefined };
      const monday01 = Date.UTC(2026, 11, 7, 1, 0, 20);
      const vaults = sweptVaults();
      const env = {} as unknown as Parameters<typeof runCrons>[0];
      yield* Effect.gen(function* () {
        yield* runCrons(env, monday01, ctx, deps);
        expect(uploads).toHaveLength(1);
        yield* runCrons(env, Date.UTC(2026, 11, 7, 1, 15), ctx, deps);
        yield* runCrons(env, Date.UTC(2026, 11, 8, 1, 0), ctx, deps);
        expect(uploads).toHaveLength(1);
        vaults.swept.length = 0;
        yield* runCrons(env, monday01, ctx, {
          sweepStalePendingUploads: () =>
            Effect.fail(
              new PendingCleanupFailed({ cause: new Error("list failed") })
            ),
        });
        // A failed sweep doesn't stop the backend's jobs.
        expect(vaults.swept).toMatchObject([
          { tasks: expect.arrayContaining(["sweepOrphanedObjects"]) },
        ]);
      }).pipe(Effect.provide(cronLayer(vaults)));
    })
  );

  it.live("deletes expired idempotency keys at a quarter to", () =>
    Effect.gen(function* () {
      const keys = () =>
        GlobalDatabase.use(
          ({ sql }) =>
            sql<{ id: string }>`SELECT id FROM api_idempotency_keys ORDER BY id`
        );
      const putKey = (id: string, expiresAt: number) =>
        GlobalDatabase.use(
          ({ sql }) =>
            sql`INSERT INTO api_idempotency_keys ${sql.insert({
              created_at: 1,
              creation_time: 1,
              expires_at: expiresAt,
              id,
              key_hash: id,
              method: "POST",
              path: "/v1/cards",
              request_hash: "hash",
              response_body: "null",
              response_status: 0,
              state: "pending",
              updated_at: 1,
              user_id: TEAK_USER,
            })}`
        );
      yield* Effect.gen(function* () {
        yield* putKey("expired", 1);
        yield* putKey("kept", Date.now() + 60_000);
        const env = {} as unknown as Parameters<typeof runCrons>[0];
        const ctx = { waitUntil: () => undefined };
        yield* runCrons(env, Date.UTC(2026, 11, 7, 3, 0), ctx);
        expect(yield* keys()).toHaveLength(2);
        yield* runCrons(env, Date.UTC(2026, 11, 7, 3, 45), ctx);
        expect(yield* keys()).toEqual([{ id: "kept" }]);
      }).pipe(Effect.provide(cronLayer()));
    })
  );

  it.live("deletes cards Trash kept past its retention", () =>
    Effect.gen(function* () {
      const old = yield* createCard({ content: "Old", cardType: "text" });
      const recent = yield* createCard({ content: "Recent", cardType: "text" });
      yield* bg().writing(
        Effect.fnUntraced(function* (ctx) {
          yield* ctx.docs.patch(vault.cards, old, {
            deletedAt: now - 31 * 86_400_000,
            isDeleted: true,
          });
          yield* ctx.docs.patch(vault.cards, recent, {
            deletedAt: now,
            isDeleted: true,
          });
        })
      );
      expect(
        yield* vaultSweeps(bg(), ["cleanupOldDeletedCards", "unknown"])
      ).toEqual({
        failed: ["unknown"],
      });
      expect(documents(world, vault.cards).map((card) => card.id)).toEqual([
        recent,
      ]);
      expect(
        outbox().some(
          (row) => row.kind === "deleteObjects" || row.kind === "cardProcessing"
        )
      ).toBe(true);
    })
  );

  it.live("clears expired search caches", () =>
    Effect.gen(function* () {
      yield* world.put("semanticSearchResults", [
        doc("semanticSearchResults", {
          createdAt: 1,
          expiresAt: now - 1,
          key: "a",
          ranking: [],
        }),
        doc("semanticSearchResults", {
          createdAt: 1,
          expiresAt: now + 60_000,
          key: "b",
          ranking: [],
        }),
      ]);
      yield* vaultSweeps(bg(), ["cleanupSemanticSearchCache"]);
      expect(
        documents(world, vault.semanticSearchResults).map((row) => row.key)
      ).toEqual(["b"]);
    })
  );
});

describe("the expired idempotency key clean-up", () => {
  it.live("deletes each batch with one statement and keeps live keys", () =>
    Effect.gen(function* () {
      const sqlite = migratedGlobalDb();
      const add = sqlite.prepare(
        "INSERT INTO api_idempotency_keys (id, creation_time, user_id, key_hash, method, path, request_hash, state, response_status, response_body, expires_at, created_at, updated_at) VALUES (?1, 1, 'u', ?1, 'POST', '/v1/cards', 'r', 'completed', 200, 'null', ?2, 1, 1)"
      );
      sqlite.transaction(() => {
        for (let index = 0; index < 1200; index += 1) {
          add.run(`expired-${index}`, 1);
        }
        add.run("live", Date.now() + 60_000);
      })();
      // The fake runs `query` once per statement executed.
      let executed = 0;
      const query = sqlite.query.bind(sqlite);
      sqlite.query = ((text: string) => {
        executed += 1;
        return query(text);
      }) as typeof sqlite.query;
      const deleted = yield* cleanUpIdempotencyKeys().pipe(
        Effect.provide(GlobalDatabase.layer(fakeD1(sqlite)))
      );
      expect(deleted).toBe(1200);
      expect(executed).toBe(3);
      expect(sqlite.query("SELECT id FROM api_idempotency_keys").all()).toEqual(
        [{ id: "live" }]
      );
    })
  );
});
