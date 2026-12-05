import { describe, expect, test } from "bun:test";
import type { MaintenanceTask } from "@teak/files-protocol";
import { fakeConvexEnv, TEST_CONVEX_SITE_URL } from "../test/fakeConvex";
import { createTestRun } from "../test/fakeRun";
import type { OpCaller } from "./deps";
import { callFilesOp } from "./filesOps";
import { runMaintenance, startMaintenanceTask } from "./maintenance";
import type { BackgroundEnv } from "./runtime";

const DAY_MS = 24 * 60 * 60 * 1000;

const fakeMaintenance = (errors: Array<{ code: number; message: string }>) => {
  const created: Array<{ id: string; params: unknown }> = [];
  const binding = {
    createBatch: (batch: {
      instances: Array<{ id: string; params: unknown }>;
    }) => {
      created.push(...batch.instances);
      return Promise.resolve({
        created: [],
        errors: errors.map((error) => ({ ...error, index: 0 })),
      });
    },
  };
  return { binding: binding as unknown as Workflow, created };
};

const setup = (
  task: MaintenanceTask,
  handlers: Parameters<typeof createTestRun>[1]["handlers"]
) =>
  createTestRun(
    { task },
    {
      handlers,
    }
  );

describe("startMaintenanceTask", () => {
  test("names the instance by task, UTC day and deployment", async () => {
    const workflows = fakeMaintenance([]);
    const env = {
      ...fakeConvexEnv,
      MAINTENANCE: workflows.binding,
    } as unknown as BackgroundEnv;
    const now = new Date("2026-10-16T02:00:00Z");

    await startMaintenanceTask(env, TEST_CONVEX_SITE_URL, "card-cleanup", now);
    await startMaintenanceTask(
      env,
      "https://other-deployment.convex.site",
      "card-cleanup",
      now
    );

    const [first, second] = workflows.created;
    expect(first?.id).toMatch(/^card-cleanup-2026-10-16-[0-9a-f]{8}$/u);
    expect(second?.id).toMatch(/^card-cleanup-2026-10-16-[0-9a-f]{8}$/u);
    expect(first?.id).not.toBe(second?.id);
    expect(first?.params).toEqual({
      convexSiteUrl: TEST_CONVEX_SITE_URL,
      task: "card-cleanup",
    });
  });

  test("a second firing the same day is a no-op, but other failures throw", async () => {
    const env = (code: number) =>
      ({
        ...fakeConvexEnv,
        MAINTENANCE: fakeMaintenance([{ code, message: "nope" }]).binding,
      }) as unknown as BackgroundEnv;

    await startMaintenanceTask(
      env(10_405),
      TEST_CONVEX_SITE_URL,
      "orphan-sweep"
    );
    await expect(
      startMaintenanceTask(env(10_001), TEST_CONVEX_SITE_URL, "orphan-sweep")
    ).rejects.toThrow("maintenance_start_failed:nope");
  });
});

// Convex's paginated read over Trash: the cursor is a position in the
// original order, so cards deleted behind it are never read again.
const trashPages =
  (order: string[], inTrash: (id: string) => boolean = () => true) =>
  ({ cursor, limit }: Record<string, unknown>) => {
    const start = cursor === null ? 0 : Number(cursor);
    const end = start + (limit as number);
    return {
      cards: order
        .slice(start, end)
        .filter(inTrash)
        .map((_id) => ({ _id })),
      cursor: String(end),
      done: end >= order.length,
    };
  };

describe("card cleanup", () => {
  test("pages through every card past retention, then prunes tombstones", async () => {
    const trash = Array.from({ length: 23 }, (_, index) => `card-${index}`);
    let cutoffs: number[] = [];
    const test = setup("card-cleanup", {
      "card/trashCleanup:cleanupDeletedCard": ({ cardId, cutoff }) => {
        cutoffs.push(cutoff as number);
        trash.splice(trash.indexOf(cardId as string), 1);
        return { deleted: true };
      },
      "card/trashCleanup:getCardsPendingCleanup": trashPages([...trash], (id) =>
        trash.includes(id)
      ),
      "publicApiTombstones:pruneExpiredCardTombstones": () => ({
        deleted: 0,
        hasMore: false,
      }),
    });

    expect(await runMaintenance(test.run, { convex: test.convex })).toEqual({
      cleaned: 23,
    });

    expect(trash).toEqual([]);
    cutoffs = [...new Set(cutoffs)];
    expect(cutoffs).toHaveLength(1);
    expect(cutoffs[0]).toBeLessThanOrEqual(Date.now() - 30 * DAY_MS);
    expect(
      test.callsTo("publicApiTombstones:pruneExpiredCardTombstones")
    ).toHaveLength(1);
  });

  test("a card whose delete fails stays in Trash without holding up the rest", async () => {
    const trash = ["card-broken", "card-a", "card-b"];
    const test = setup("card-cleanup", {
      "card/trashCleanup:cleanupDeletedCard": ({ cardId }) => {
        if (cardId === "card-broken") {
          throw new Error("delete failed");
        }
        trash.splice(trash.indexOf(cardId as string), 1);
        return { deleted: true };
      },
      "card/trashCleanup:getCardsPendingCleanup": trashPages([...trash], (id) =>
        trash.includes(id)
      ),
      "publicApiTombstones:pruneExpiredCardTombstones": () => ({
        deleted: 0,
        hasMore: false,
      }),
    });

    expect(await runMaintenance(test.run, { convex: test.convex })).toEqual({
      cleaned: 2,
    });
    expect(trash).toEqual(["card-broken"]);
  });

  test("cards that keep failing ahead of a full page don't hold back a newer card", async () => {
    const broken = Array.from({ length: 11 }, (_, index) => `card-${index}`);
    const trash = [...broken, "card-good"];
    const test = setup("card-cleanup", {
      "card/trashCleanup:cleanupDeletedCard": ({ cardId }) => {
        if (broken.includes(cardId as string)) {
          throw new Error("delete failed");
        }
        trash.splice(trash.indexOf(cardId as string), 1);
        return { deleted: true };
      },
      "card/trashCleanup:getCardsPendingCleanup": trashPages([...trash], (id) =>
        trash.includes(id)
      ),
      "publicApiTombstones:pruneExpiredCardTombstones": () => ({
        deleted: 0,
        hasMore: false,
      }),
    });

    expect(await runMaintenance(test.run, { convex: test.convex })).toEqual({
      cleaned: 1,
    });
    expect(trash).toEqual(broken);
  });

  test("a run where every card fails tries each card once and ends", async () => {
    const stuck = Array.from({ length: 25 }, (_, index) => ({
      _id: `card-${index}`,
    }));
    const test = setup("card-cleanup", {
      "card/trashCleanup:cleanupDeletedCard": () => ({ deleted: false }),
      "card/trashCleanup:getCardsPendingCleanup": trashPages(
        stuck.map((card) => card._id)
      ),
      "publicApiTombstones:pruneExpiredCardTombstones": () => ({
        deleted: 0,
        hasMore: false,
      }),
    });

    expect(await runMaintenance(test.run, { convex: test.convex })).toEqual({
      cleaned: 0,
    });
    const tried = test
      .callsTo("card/trashCleanup:cleanupDeletedCard")
      .map((call) => call.args.cardId);
    expect(tried).toEqual(stuck.map((card) => card._id));
  });

  test("a run stops once too many cards have failed", async () => {
    const stuck = Array.from({ length: 500 }, (_, index) => `card-${index}`);
    const limits: number[] = [];
    const pages = trashPages(stuck);
    const test = setup("card-cleanup", {
      "card/trashCleanup:cleanupDeletedCard": () => ({ deleted: false }),
      "card/trashCleanup:getCardsPendingCleanup": (args) => {
        limits.push(args.limit as number);
        return pages(args);
      },
      "publicApiTombstones:pruneExpiredCardTombstones": () => ({
        deleted: 0,
        hasMore: false,
      }),
    });

    expect(await runMaintenance(test.run, { convex: test.convex })).toEqual({
      cleaned: 0,
    });
    expect(new Set(limits)).toEqual(new Set([10]));
    expect(test.callsTo("card/trashCleanup:cleanupDeletedCard")).toHaveLength(
      100
    );
  });

  test("pages with nothing to clean don't end the run before a later card", async () => {
    // A moved account's cards fill the first pages: Convex passes them over.
    const moved = Array.from({ length: 35 }, (_, index) => `moved-${index}`);
    const trash = ["card-good"];
    const test = setup("card-cleanup", {
      "card/trashCleanup:cleanupDeletedCard": ({ cardId }) => {
        trash.splice(trash.indexOf(cardId as string), 1);
        return { deleted: true };
      },
      "card/trashCleanup:getCardsPendingCleanup": trashPages(
        [...moved, "card-good"],
        (id) => trash.includes(id)
      ),
      "publicApiTombstones:pruneExpiredCardTombstones": () => ({
        deleted: 0,
        hasMore: false,
      }),
    });

    expect(await runMaintenance(test.run, { convex: test.convex })).toEqual({
      cleaned: 1,
    });
    expect(trash).toEqual([]);
  });
});

describe("export cleanup", () => {
  const artifact = (job: string) => `exports/0123456789abcdef/${job}.zip`;

  test("expires jobs whose archive is deleted and keeps one whose delete failed", async () => {
    const ready = new Set(["job-a", "job-b", "job-c"]);
    const expired: string[] = [];
    const test = setup("export-cleanup", {
      "dataExport:expireJob": ({ jobId }) => {
        ready.delete(jobId as string);
        expired.push(jobId as string);
        return null;
      },
      "dataExport:findExpiredReadyJobs": ({ limit }) =>
        [...ready]
          .slice(0, limit as number)
          .map((_id) => ({ _id, artifactKey: artifact(_id) })),
    });
    for (const job of ready) {
      for (const suffix of ["", ".checkpoint.json", ".result.json"]) {
        test.bucket.objects.set(`${artifact(job)}${suffix}`, {
          bytes: new Uint8Array([1]),
        });
      }
    }
    const ops: OpCaller = (spec) =>
      (spec.params.keys as string[]).includes(artifact("job-b"))
        ? Promise.reject(new Error("files_worker_error:INTERNAL:500:r"))
        : callFilesOp(test.env, spec);

    await expect(
      runMaintenance(test.run, { convex: test.convex, ops })
    ).rejects.toThrow("export_artifact_delete_failed:1");

    expect(expired).toEqual(["job-a", "job-c"]);
    expect(ready).toEqual(new Set(["job-b"]));
    expect([...test.bucket.objects.keys()]).toEqual([
      artifact("job-b"),
      `${artifact("job-b")}.checkpoint.json`,
      `${artifact("job-b")}.result.json`,
    ]);
  });
});

describe("email receipt cleanup", () => {
  test("prunes receipts page by page until none are left past retention", async () => {
    const remaining = [200, 200, 37];
    const test = setup("receipt-cleanup", {
      "inbound/ingest:pruneReceipts": () => {
        const deleted = remaining.shift() ?? 0;
        return { deleted, hasMore: deleted === 200 };
      },
    });

    expect(await runMaintenance(test.run, { convex: test.convex })).toEqual({
      pruned: 437,
    });
    expect(remaining).toEqual([]);
  });
});

describe("orphan sweep", () => {
  test("reports week-old objects nothing references and sweeps the vector ledger", async () => {
    const old = Date.now() - 8 * DAY_MS;
    const test = setup("orphan-sweep", {
      "embedding/sweep:sweepVectorLedger": () => ({ complete: true }),
      "storage/orphanSweep:pageNonCardReferencedKeys": ({ cursor, source }) => {
        if (source !== "imports") {
          return { continueCursor: "", isDone: true, keys: [] };
        }
        return cursor
          ? {
              continueCursor: "",
              isDone: true,
              keys: ["users/u1/imports/source.zip"],
            }
          : { continueCursor: "imports-2", isDone: false, keys: [] };
      },
      "storage/orphanSweep:listPrefix": () => "users/",
      "storage/orphanSweep:logOrphanReport": () => null,
      "storage/orphanSweep:pageSweepCards": ({ cursor }) =>
        cursor
          ? {
              cards: [{ thumbnailKey: "users/u1/cards/c2/thumb.webp" }],
              continueCursor: "",
              isDone: true,
            }
          : {
              cards: [{ fileKey: "users/u1/cards/c1/file/a.png" }],
              continueCursor: "page-2",
              isDone: false,
            },
    });
    const put = (key: string, uploadedAt: number, size = 10) =>
      test.bucket.objects.set(key, {
        bytes: new Uint8Array(size),
        uploadedAt,
      });
    put("users/u1/cards/c1/file/a.png", old);
    put("users/u1/cards/c2/thumb.webp", old);
    put("users/u1/imports/source.zip", old);
    put("users/u1/cards/gone/file/b.png", old, 25);
    put("users/u1/cards/new/file/c.png", Date.now());

    await runMaintenance(test.run, { convex: test.convex });

    expect(
      test.callsTo("storage/orphanSweep:logOrphanReport")[0]?.args
    ).toEqual({ orphanBytes: 25, orphanCount: 1, scannedObjects: 5 });
    expect(test.callsTo("embedding/sweep:sweepVectorLedger")).toHaveLength(1);
  });
});
