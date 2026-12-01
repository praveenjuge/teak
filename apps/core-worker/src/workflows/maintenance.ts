import { internal } from "@teak/convex/_generated/api";
import type { Id } from "@teak/convex/_generated/dataModel";
import { exportArtifactObjectKeys } from "@teak/convex/export/artifactKey";
import { TRASH_RETENTION_MS } from "@teak/convex/shared/constants";
import { cardStorageObjectKeys } from "@teak/convex/storage/cardObjectKeys";
import type {
  FilesOpOutcome,
  MaintenanceParams,
  MaintenanceTask,
} from "@teak/files-protocol";
import { sha256Hex } from "@teak/files-protocol";
import type { FunctionArgs } from "convex/server";
import { type ConvexRpc, isConvexRpcUnavailable } from "../convexRpc";
import { errorMessage } from "../errors";
import { reportBackgroundError } from "../telemetry";
import {
  type OpCaller,
  type OpDeps,
  resolveOpDeps,
  withinBudget,
} from "./deps";
import { DUPLICATE_INSTANCE_CODES, workflowBinding } from "./dispatch";
import {
  type BackgroundEnv,
  CONVEX_STEP,
  exponentialStep,
  stepPages,
  type WorkflowRun,
} from "./runtime";

const CARD_CLEANUP_BATCH = 10;
// Each page re-reads the cards that failed before it, so a run that keeps
// failing ends here rather than reading past a growing skip list.
const MAX_FAILED_CARDS = 100;
const EXPORT_CLEANUP_BATCH = 25;
const ITEM_CLEANUP_PAGE_SIZE = 200;
const MAX_PAGES = 1000;
const ORPHAN_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const SWEEP_CARDS_PAGE_SIZE = 500;
const SWEEP_LIST_LIMIT = 1000;
const MAX_SWEEP_CARD_PAGES = 4000;
const MAX_SWEEP_LIST_PAGES = 2000;
const SWEEP_REFERENCE_PAGE_SIZE = 100;
const MAX_SWEEP_REFERENCE_PAGES = 4000;
const SWEEP_STEP = exponentialStep(3, 60_000, "30 minutes");

export const startMaintenanceTask = async (
  env: BackgroundEnv,
  convexSiteUrl: string,
  task: MaintenanceTask,
  now: Date = new Date()
): Promise<void> => {
  const workflows = workflowBinding(env, "maintenance");
  if (!workflows) {
    throw new Error("workflow_missing:maintenance");
  }
  const deployment = (await sha256Hex(convexSiteUrl)).slice(0, 8);
  const id = `${task}-${now.toISOString().slice(0, 10)}-${deployment}`;
  const { errors } = await workflows.createBatch({
    instances: [{ id, params: { convexSiteUrl, task } }],
  });
  const failure = errors.find(
    (error) => !DUPLICATE_INSTANCE_CODES.has(error.code)
  );
  if (failure) {
    throw new Error(`maintenance_start_failed:${failure.message}`);
  }
};

interface TaskContext {
  convex: ConvexRpc;
  ops: OpCaller;
  run: WorkflowRun<MaintenanceParams>;
}

// A card whose delete fails rolls back whole and stays in Trash for the next
// run; one such card must not stop the cards trashed after it.
const cleanUpCard = async (
  convex: ConvexRpc,
  cardId: Id<"cards">,
  cutoff: number
): Promise<boolean> => {
  try {
    const outcome = await convex.mutation(
      internal.card.trashCleanup.cleanupDeletedCard,
      { cardId, cutoff }
    );
    return outcome.deleted;
  } catch (error) {
    if (isConvexRpcUnavailable(error)) {
      throw error;
    }
    console.error("[maintenance] Trash cleanup failed for a card", {
      cardId,
      error: errorMessage(error),
    });
    return false;
  }
};

const cleanUpCards = async ({ convex, run }: TaskContext) => {
  const { step } = run;
  const cutoff = await step.do("cutoff", async () =>
    Promise.resolve(Date.now() - TRASH_RETENTION_MS)
  );
  let cleaned = 0;
  const skipped = new Set<string>();
  for await (const result of stepPages(
    step,
    "clean up cards",
    CONVEX_STEP,
    async () => {
      const startedAt = Date.now();
      const failedIds: string[] = [];
      let deleted = 0;
      for (;;) {
        if (skipped.size + failedIds.length >= MAX_FAILED_CARDS) {
          return { deleted, failedIds, more: false };
        }
        const limit = CARD_CLEANUP_BATCH + skipped.size + failedIds.length;
        const candidates = await convex.query(
          internal.card.trashCleanup.getCardsPendingCleanup,
          { limit, olderThan: cutoff }
        );
        const fresh = candidates.filter(
          (row) => !(skipped.has(row._id) || failedIds.includes(row._id))
        );
        for (const candidate of fresh) {
          if (await cleanUpCard(convex, candidate._id, cutoff)) {
            deleted += 1;
          } else {
            failedIds.push(candidate._id);
          }
        }
        if (candidates.length < limit || fresh.length === 0) {
          return { deleted, failedIds, more: false };
        }
        if (!withinBudget(startedAt)) {
          return { deleted, failedIds, more: true };
        }
      }
    },
    { maxPages: MAX_PAGES }
  )) {
    cleaned += result.deleted;
    for (const id of result.failedIds) {
      skipped.add(id);
    }
    if (!result.more) {
      break;
    }
  }
  await step.do("prune card tombstones", CONVEX_STEP, async () => {
    await convex.mutation(
      internal.publicApiTombstones.pruneExpiredCardTombstones,
      {}
    );
    return null;
  });
  return { cleaned };
};

const cleanUpExports = async ({ convex, ops, run }: TaskContext) => {
  const { step } = run;
  const nowMs = await step.do("now", async () => Promise.resolve(Date.now()));
  let expired = 0;
  let failed = 0;
  const skipped = new Set<string>();
  for await (const result of stepPages(
    step,
    "expire exports",
    CONVEX_STEP,
    async () => {
      const limit = EXPORT_CLEANUP_BATCH + skipped.size;
      const jobs: Array<{ _id: Id<"exportJobs">; artifactKey?: string }> =
        await convex.query(internal.dataExport.findExpiredReadyJobs, {
          limit,
          nowMs,
        });
      const failedIds: string[] = [];
      let pageExpired = 0;
      for (const job of jobs.filter((row) => !skipped.has(row._id))) {
        if (job.artifactKey) {
          const deleted = await ops({
            op: "delete-objects",
            params: { keys: exportArtifactObjectKeys(job.artifactKey) },
          }).catch((error: unknown) => {
            console.error("[workflows/maintenance] artifact delete failed", {
              error: errorMessage(error),
              jobId: job._id,
            });
            return null;
          });
          if (deleted?.kind !== "ok") {
            failedIds.push(job._id);
            continue;
          }
        }
        for (;;) {
          const items = await convex.mutation(
            internal.dataExport.deleteJobItemsPage,
            { jobId: job._id, numItems: ITEM_CLEANUP_PAGE_SIZE }
          );
          if (!items.hasMore) {
            break;
          }
        }
        await convex.mutation(internal.dataExport.expireJob, {
          jobId: job._id,
        });
        pageExpired += 1;
      }
      return { expired: pageExpired, failedIds, more: jobs.length === limit };
    },
    { maxPages: MAX_PAGES }
  )) {
    expired += result.expired;
    failed += result.failedIds.length;
    for (const id of result.failedIds) {
      skipped.add(id);
    }
    if (!result.more) {
      break;
    }
  }
  if (failed > 0) {
    throw new Error(`export_artifact_delete_failed:${String(failed)}`);
  }
  return { expired };
};

const REFERENCE_SOURCES: FunctionArgs<
  typeof internal.storage.orphanSweep.pageNonCardReferencedKeys
>["source"][] = [
  "uploads",
  "imports",
  "pendingLinkedPdfs",
  "failedLinkedPdfs",
  "exports",
];

const collectNonCardReferences = async (
  convex: ConvexRpc,
  referenced: Set<string>
) => {
  for (const source of REFERENCE_SOURCES) {
    let cursor: string | null = null;
    for (let page = 0; page < MAX_SWEEP_REFERENCE_PAGES; page += 1) {
      const result: {
        continueCursor: string;
        isDone: boolean;
        keys: string[];
      } = await convex.query(
        internal.storage.orphanSweep.pageNonCardReferencedKeys,
        { cursor, numItems: SWEEP_REFERENCE_PAGE_SIZE, source }
      );
      for (const key of result.keys) {
        referenced.add(key);
      }
      if (result.isDone) {
        break;
      }
      cursor = result.continueCursor;
    }
  }
};

const sweepOrphans = async ({ convex, ops }: TaskContext) => {
  const referenced = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_SWEEP_CARD_PAGES; page += 1) {
    const cards = await convex.query(
      internal.storage.orphanSweep.pageSweepCards,
      { cursor, numItems: SWEEP_CARDS_PAGE_SIZE }
    );
    for (const card of cards.cards) {
      for (const key of cardStorageObjectKeys(card)) {
        referenced.add(key);
      }
    }
    if (cards.isDone) {
      break;
    }
    cursor = cards.continueCursor;
  }
  await collectNonCardReferences(convex, referenced);
  const prefix = await convex.query(
    internal.storage.orphanSweep.listPrefix,
    {}
  );
  const cutoff = Date.now() - ORPHAN_GRACE_MS;
  let listCursor: string | null = null;
  let scannedObjects = 0;
  let orphanCount = 0;
  let orphanBytes = 0;
  for (let page = 0; page < MAX_SWEEP_LIST_PAGES; page += 1) {
    const listed: FilesOpOutcome<{
      cursor: string | null;
      objects: Array<{ key: string; lastModified: number; size: number }>;
    }> = await ops({
      op: "list-objects",
      params: {
        limit: SWEEP_LIST_LIMIT,
        prefix,
        ...(listCursor ? { cursor: listCursor } : {}),
      },
    });
    if (listed.kind !== "ok") {
      throw new Error("list_objects_unavailable");
    }
    for (const object of listed.data.objects) {
      scannedObjects += 1;
      if (!referenced.has(object.key) && object.lastModified <= cutoff) {
        orphanCount += 1;
        orphanBytes += object.size;
      }
    }
    listCursor = listed.data.cursor;
    if (!listCursor) {
      break;
    }
  }
  const report = { orphanBytes, orphanCount, scannedObjects };
  await convex.mutation(internal.storage.orphanSweep.logOrphanReport, report);
  return report;
};

const sweepStorage = async (context: TaskContext) => {
  const { convex, run } = context;
  const results = await Promise.allSettled([
    run.step.do("sweep orphaned objects", SWEEP_STEP, () =>
      sweepOrphans(context)
    ),
    run.step.do("sweep vector ledger", SWEEP_STEP, () =>
      convex.action(internal.embedding.sweep.sweepVectorLedger, {})
    ),
  ]);
  for (const result of results) {
    if (result.status === "rejected") {
      throw result.reason;
    }
  }
  return null;
};

const pruneEmailReceipts = async ({ convex, run }: TaskContext) => {
  let pruned = 0;
  for await (const result of stepPages(
    run.step,
    "prune email receipts",
    CONVEX_STEP,
    () => convex.mutation(internal.inbound.ingest.pruneReceipts, {}),
    { maxPages: MAX_PAGES }
  )) {
    pruned += result.deleted;
    if (!result.hasMore) {
      break;
    }
  }
  return { pruned };
};

const TASKS: Record<
  MaintenanceTask,
  (context: TaskContext) => Promise<unknown>
> = {
  "card-cleanup": cleanUpCards,
  "export-cleanup": cleanUpExports,
  "orphan-sweep": sweepStorage,
  "receipt-cleanup": pruneEmailReceipts,
};

export const runMaintenance = async (
  run: WorkflowRun<MaintenanceParams>,
  deps: OpDeps = {}
): Promise<unknown> => {
  const { convex, ops } = resolveOpDeps(run, deps);
  const { task } = run.params;
  const handler = TASKS[task];
  if (!handler) {
    throw new Error(`unknown_maintenance_task:${String(task)}`);
  }
  try {
    const result = await handler({ convex, ops, run });
    console.log("[workflows/maintenance] done", { result, task });
    return result;
  } catch (error) {
    await reportBackgroundError(run.env, undefined, error, {
      convexSiteUrl: run.params.convexSiteUrl,
      task: `maintenance:${task}`,
    });
    throw error;
  }
};
