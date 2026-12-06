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
