import { describe, expect, test } from "bun:test";
import { CRONS, type CronTask, cronTasksOn } from "@teak/convex/cronSchedules";
import { createConvexRpc } from "../convexRpc";
import {
  createFakeConvex,
  type FakeHandler,
  TEST_RPC_ROOT_SECRET,
  TEST_SIGNING_SECRET,
} from "../test/fakeConvex";
import { FakeBucket } from "../test/testsupport";
import { type CronDeps, type CronEnv, handleScheduled } from "./cron";

const PROD = "https://prod-deployment.convex.site";
const DEV = "https://dev-deployment.convex.site";
const SCHEDULED_AT = Date.parse("2026-10-19T04:00:00Z");

const env = (overrides: Partial<CronEnv> = {}) =>
  ({
    BUCKET: new FakeBucket() as unknown as R2Bucket,
    CONVEX_SITE_URLS: `${PROD},${DEV}`,
    FILES_SIGNING_SECRET: TEST_SIGNING_SECRET,
    WORKFLOW_RPC_ROOT_SECRET: TEST_RPC_ROOT_SECRET,
    ...overrides,
  }) as CronEnv;

const nothingExpired = () => ({ deleted: 0, hasMore: false });

const setup = (
  deps: Partial<CronDeps> = {},
  handlers: Record<string, FakeHandler> = {}
) => {
  const fakes = new Map(
    [PROD, DEV].map((url) => [
      url,
      createFakeConvex({
        "dataImport:findExpiredUploads": () => [],
        "card/pasteLinks:sweepFinishedLinkPastes": () => ({ deleted: 0 }),
        "fileUploads:findExpiredSessions": () => [],
        "folder/rules:deleteExpiredFolderRuleRuns": () => ({ done: true }),
        "operationalRetention:startIdempotencyCleanup": () => null,
        "search/relevanceCache:cleanupExpired": nothingExpired,
        "search/semanticCache:cleanupExpired": nothingExpired,
        ...handlers,
      }),
    ])
  );
  const calls: string[] = [];
  const run = async (cron: string, cronEnv = env()) => {
    await handleScheduled(
      { cron, scheduledTime: SCHEDULED_AT },
      cronEnv,
      { waitUntil: () => undefined },
      {
        convex: (url) => createConvexRpc(cronEnv, url, fakes.get(url)?.fetcher),
        enqueueAiBackfill: (_env, { convexSiteUrl: url }) => {
          calls.push(`ai-backfill ${url}`);
          return Promise.resolve(3);
        },
        reconcileWorkflows: () => {
          calls.push("reconcile");
          return Promise.resolve({
            checked: 0,
            completed: 0,
            errored: 0,
            pruned: 0,
            running: 0,
          });
        },
        startMaintenanceTask: (_env, url, task, now) => {
          calls.push(`${task} ${url} ${now.toISOString()}`);
          return Promise.resolve();
        },
        sweepStalePendingUploads: () => {
          calls.push("pending-sweep");
          return Promise.resolve({ complete: true, deleted: 0 });
        },
        ...deps,
      }
    );
  };
  const convexCalls = (url: string, name: string) =>
    fakes.get(url)?.callsTo(name) ?? [];
  return { calls, convexCalls, run };
};

describe("Cron Triggers", () => {
  const at = new Date(SCHEDULED_AT).toISOString();

  test.each([
    [CRONS.cleanupOldDeletedCards.schedule, ["card-cleanup"]],
    [
      CRONS.cleanupExpiredExports.schedule,
      ["export-cleanup", "receipt-cleanup"],
    ],
  ])("%s starts %p in every deployment", async (cron, tasks) => {
    const { calls, run } = setup();
    await run(cron);
    expect(
      calls.filter((call) => !call.startsWith("ai-backfill")).sort()
    ).toEqual(
      tasks
        .flatMap((task) => [PROD, DEV].map((url) => `${task} ${url} ${at}`))
        .sort()
    );
  });

  test("the two cleanups that left Convex's crons each call their mutation once per deployment", async () => {
    const { convexCalls, run } = setup();
    await run(CRONS.cleanupFinishedLinkPastes.schedule);
    await run(CRONS.cleanupExpiredFolderRuleRuns.schedule);
    for (const url of [PROD, DEV]) {
      expect(
        convexCalls(url, "card/pasteLinks:sweepFinishedLinkPastes")
      ).toHaveLength(1);
      expect(
        convexCalls(url, "folder/rules:deleteExpiredFolderRuleRuns")
      ).toHaveLength(1);
    }
  });

  test("every Cloudflare cron task runs on the schedule CRONS gives it", async () => {
    const ranBy: Record<string, (ctx: ReturnType<typeof setup>) => boolean> = {
      aiMetadataBackfill: ({ calls }) => calls.includes(`ai-backfill ${PROD}`),
      cleanupAbandonedImportUploads: ({ convexCalls }) =>
        convexCalls(PROD, "dataImport:findExpiredUploads").length > 0,
      cleanupExpiredExports: ({ calls }) =>
        calls.some((call) => call.startsWith("export-cleanup ")),
      cleanupExpiredFolderRuleRuns: ({ convexCalls }) =>
        convexCalls(PROD, "folder/rules:deleteExpiredFolderRuleRuns").length >
        0,
      cleanupExpiredIdempotency: ({ convexCalls }) =>
        convexCalls(PROD, "operationalRetention:startIdempotencyCleanup")
          .length > 0,
      cleanupExpiredUploadSessions: ({ convexCalls }) =>
        convexCalls(PROD, "fileUploads:findExpiredSessions").length > 0,
      cleanupFinishedLinkPastes: ({ convexCalls }) =>
        convexCalls(PROD, "card/pasteLinks:sweepFinishedLinkPastes").length > 0,
      cleanupInboundEmailReceipts: ({ calls }) =>
        calls.some((call) => call.startsWith("receipt-cleanup ")),
      cleanupOldDeletedCards: ({ calls }) =>
        calls.some((call) => call.startsWith("card-cleanup ")),
      cleanupSemanticSearchCache: ({ convexCalls }) =>
        convexCalls(PROD, "search/semanticCache:cleanupExpired").length > 0,
      reconcileWorkflows: ({ calls }) => calls.includes("reconcile"),
      sweepOrphanedObjects: ({ calls }) =>
        calls.some((call) => call.startsWith("orphan-sweep ")),
      sweepStalePendingUploads: ({ calls }) => calls.includes("pending-sweep"),
    };
    for (const task of cronTasksOn("cloudflare")) {
      const ctx = setup();
      await ctx.run(CRONS[task].schedule);
      const check = ranBy[task as CronTask];
      expect({ ran: check ? check(ctx) : "no check", task }).toEqual({
        ran: true,
        task,
      });
    }
  });

  test("the development profile runs hourly tasks every six hours and the AI backfill daily", async () => {
    const devEnv = env({ CRON_PROFILE: "development" });
    const hourly = setup();
    await hourly.run("45 * * * *", devEnv);
    await hourly.run("15 * * * *", devEnv);
    await hourly.run("0 */6 * * *", devEnv);
    expect(hourly.calls).toEqual([]);
    expect(
      hourly.convexCalls(PROD, "operationalRetention:startIdempotencyCleanup")
    ).toEqual([]);

    const sixHourly = setup();
    await sixHourly.run("45 */6 * * *", devEnv);
    await sixHourly.run("15 */6 * * *", devEnv);
    expect(sixHourly.calls).toContain("reconcile");
    expect(
      sixHourly.convexCalls(
        PROD,
        "operationalRetention:startIdempotencyCleanup"
      )
    ).toHaveLength(1);

    const daily = setup();
    await daily.run(CRONS.cleanupOldDeletedCards.schedule, devEnv);
    expect(daily.calls).toEqual(
      expect.arrayContaining([`ai-backfill ${PROD}`, `ai-backfill ${DEV}`])
    );
  });

  test("a trigger no task is scheduled on runs nothing", async () => {
    const { calls, convexCalls, run } = setup();
    await run("7 7 7 7 *");
    expect(calls).toEqual([]);
    expect(
      convexCalls(PROD, "operationalRetention:startIdempotencyCleanup")
    ).toEqual([]);
  });

  test("the weekly cron sweeps orphans per deployment and pending uploads once", async () => {
    const { calls, run } = setup();
    await run("0 4 * * 1");
    expect(calls.filter((call) => call === "pending-sweep")).toHaveLength(1);
    expect(
      calls.filter((call) => call.startsWith("orphan-sweep"))
    ).toHaveLength(2);
  });

  test("one deployment's failure doesn't stop another", async () => {
    const { calls, run } = setup({
      enqueueAiBackfill: (_env, { convexSiteUrl: url }) => {
        calls.push(`ai-backfill ${url}`);
        return url === PROD
          ? Promise.reject(new Error("claim failed"))
          : Promise.resolve(2);
      },
    });
    await run("0 */6 * * *");
    expect(calls.sort()).toEqual([`ai-backfill ${DEV}`, `ai-backfill ${PROD}`]);
  });

  test("a deployment whose task throws synchronously doesn't stop another", async () => {
    const { calls, run } = setup({
      enqueueAiBackfill: (_env, { convexSiteUrl: url }) => {
        calls.push(`ai-backfill ${url}`);
        if (url === PROD) {
          throw new Error("claim failed");
        }
        return Promise.resolve(2);
      },
    });
    await run("0 */6 * * *");
    expect(calls.sort()).toEqual([`ai-backfill ${DEV}`, `ai-backfill ${PROD}`]);
  });

  test("the hourly crons reconcile workflows and run every hourly cleanup per deployment", async () => {
    const { calls, convexCalls, run } = setup();
    await run("15 * * * *");
    await run("45 * * * *");
    expect(calls).toEqual(["reconcile", "reconcile"]);
    for (const url of [PROD, DEV]) {
      for (const name of [
        "dataImport:findExpiredUploads",
        "fileUploads:findExpiredSessions",
        "folder/rules:deleteExpiredFolderRuleRuns",
        "operationalRetention:startIdempotencyCleanup",
        "search/semanticCache:cleanupExpired",
      ]) {
        expect({ calls: convexCalls(url, name).length, name }).toEqual({
          calls: 1,
          name,
        });
      }
    }
  });

  test("a failed hourly cleanup doesn't stop the others", async () => {
    const { convexCalls, run } = setup(
      {},
      {
        "dataImport:findExpiredUploads": () => {
          throw new Error("query failed");
        },
      }
    );
    await run("45 * * * *");
    expect(convexCalls(PROD, "fileUploads:findExpiredSessions")).toHaveLength(
      1
    );
    expect(
      convexCalls(PROD, "search/semanticCache:cleanupExpired")
    ).toHaveLength(1);
  });

  test("a failed pending upload sweep doesn't fail the trigger", async () => {
    const { run } = setup({
      sweepStalePendingUploads: () => Promise.reject(new Error("list failed")),
    });
    await expect(run("0 4 * * 1")).resolves.toBeUndefined();
  });
});
