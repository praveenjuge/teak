import { TRASH_RETENTION_MS } from "@teak/shared/constants";
import type { Doc } from "@teak/shared/model";
import { and, eq, isNotNull, lt } from "drizzle-orm";
import { Effect } from "effect";
import { listVaultObjects } from "../../coreBackground";
import { pruneInboundReceipts } from "../../email/ingest";
import { runAiBackfill } from "../../workflows/cardProcessing/vault/backfill";
import { cleanupExpiredExports } from "../../workflows/export/vault/jobs";
import {
  importStagedPartKeys,
  importUserKeyPrefix,
} from "../../workflows/import/vault/constants";
import { expireAbandonedImportUploads } from "../../workflows/import/vault/runs";
import {
  cardStorageObjectKeys,
  permanentDeleteCard,
} from "../cards/deleteCard";
import { expiredUploadSessionsCleanup } from "../uploads/multipart";
import {
  cardEmbeddings,
  cards,
  exportJobs,
  fileUploadSessions,
  folderRuleRunChanges,
  folderRuleRuns,
  importJobs,
  linkedPdfs,
  searchRelevanceResults,
  semanticSearchResults,
  workflowDispatches,
} from "../vault/schema";
import type { WriteContext } from "../writes/context";
import { causeMessage, promised } from "./causeMessage";
import type { BackgroundContext } from "./context";
import { sweepFinishedLinkPastes } from "./links/pasteLinks";

// The periodic work each vault does for its own account: the queue's consumer
// runs the tasks a sweep names in the account's vault
// (src/background/sweeps.ts). Each task pages through its rows a write at a
// time, so one bad row never stops the rest, and reads nothing outside the
// vault but the Core Worker.

/** One sweep task; whatever it fails with is logged and named as failed. */
export type VaultSweep = (
  bg: BackgroundContext
) => Effect.Effect<void, unknown>;

/** Rows a sweep write handles before it commits and starts the next. */
const SWEEP_BATCH = 100;
/** Writes one task makes in one sweep, so a huge backlog spans sweeps. */
const MAX_SWEEP_WRITES = 50;

/** Runs `page` until it reports nothing left, or the write budget ends. */
const pages = Effect.fnUntraced(function* (
  bg: BackgroundContext,
  page: (ctx: WriteContext) => boolean
) {
  for (let written = 0; written < MAX_SWEEP_WRITES; written += 1) {
    if (!(yield* bg.writing(page))) {
      return;
    }
  }
});

/**
 * `cleanupOldDeletedCards` (`card/trashCleanup.ts`): cards in Trash longer
 * than the retention go for good, each on its own, so one that fails to
 * delete stays for the next run without stopping the others.
 */
const cleanUpTrash: VaultSweep = Effect.fn("sweeps.trash")(function* (bg) {
  const cutoff = bg.now() - TRASH_RETENTION_MS;
  const due = yield* bg.writing((ctx) =>
    ctx.vault
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(
          eq(cards.isDeleted, true),
          isNotNull(cards.deletedAt),
          lt(cards.deletedAt, cutoff)
        )
      )
      .limit(SWEEP_BATCH * MAX_SWEEP_WRITES)
      .all()
  );
  for (const { id } of due) {
    yield* bg
      .writing((ctx) => permanentDeleteCard(ctx, id))
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logError("[sweep] Trash cleanup failed for a card", {
            error: causeMessage(cause),
          })
        )
      );
  }
});

/** `search/*Cache:cleanupExpired`: expired meaning and best-match caches. */
const cleanUpSearchCaches: VaultSweep = Effect.fn("sweeps.searchCaches")(
  function* (bg) {
    for (const table of [semanticSearchResults, searchRelevanceResults]) {
      yield* pages(bg, (ctx) => {
        const expired = ctx.vault
          .select({ id: table.id })
          .from(table)
          .where(lt(table.expiresAt, ctx.now))
          .limit(SWEEP_BATCH)
          .all();
        for (const { id } of expired) {
          ctx.docs.delete(table, id);
        }
        return expired.length === SWEEP_BATCH;
      });
    }
  }
);

/** A run or undo that wrote a batch within this long is still going. */
const FOLDER_RULE_RUN_STALL_MS = 60 * 60 * 1000;
const FOLDER_RULE_CLEANUP_BATCH_SIZE = 100;

/**
 * `deleteExpiredFolderRuleRuns` (`folder/rules.ts`): rule runs whose Undo
 * window closed go with their recorded changes.
 */
const cleanUpFolderRuleRuns: VaultSweep = (bg) =>
  pages(bg, (ctx) => {
    const runs = ctx.docs.decode<Doc<"folderRuleRuns">>(
      folderRuleRuns,
      ctx.docs
        .select(folderRuleRuns)
        .where(lt(folderRuleRuns.expiresAt, ctx.now))
        .limit(10)
        .values()
    );
    let rowsLeft = false;
    for (const run of runs) {
      if (
        (run.status === "running" || run.status === "undoing") &&
        ctx.now - run.updatedAt < FOLDER_RULE_RUN_STALL_MS
      ) {
        ctx.docs.patch(folderRuleRuns, run._id, {
          expiresAt: ctx.now + FOLDER_RULE_RUN_STALL_MS,
        });
        continue;
      }
      const changes = ctx.vault
        .select({ id: folderRuleRunChanges.id })
        .from(folderRuleRunChanges)
        .where(eq(folderRuleRunChanges.runId, run._id))
        .limit(FOLDER_RULE_CLEANUP_BATCH_SIZE)
        .all();
      for (const change of changes) {
        ctx.docs.delete(folderRuleRunChanges, change.id);
      }
      if (changes.length < FOLDER_RULE_CLEANUP_BATCH_SIZE) {
        ctx.docs.delete(folderRuleRuns, run._id);
      } else {
        rowsLeft = true;
      }
    }
    return runs.length === 10 || rowsLeft;
  });

/** A due outbox row this old means the vault's alarm stopped taking rows. */
const PENDING_STALL_MS = 15 * 60 * 1000;

/**
 * `workflowDispatchWatchdog`: a vault whose due rows sat unsent is reported,
 * and the sweep's own call re-arms its alarm (`UserVault.runSweeps`).
 */
const watchOutbox: VaultSweep = Effect.fn("sweeps.outboxWatch")(function* (bg) {
  const stalled = yield* bg.writing(
    (ctx) =>
      ctx.vault
        .select({ id: workflowDispatches.id })
        .from(workflowDispatches)
        .where(
          and(
            eq(workflowDispatches.state, "pending"),
            lt(workflowDispatches.notBefore, ctx.now - PENDING_STALL_MS)
          )
        )
        .limit(100)
        .all().length
  );
  if (stalled > 0) {
    yield* Effect.logError("[sweep] workflow_dispatch_stalled", {
      stalledPending: stalled,
      teakUserId: bg.teakUserId,
    });
  }
});

/** Exhausted embeds and stuck deletes are reported this long after. */
const LOST_EMBED_JOB_MS = 60 * 60 * 1000;

/**
 * `sweepVectorLedger` (`embedding/sweep.ts`), for one vault: reports
 * stuck vector deletes, rows without cards, exhausted embeds and lost jobs.
 * Report only.
 */
const sweepVectorLedger: VaultSweep = Effect.fn("sweeps.vectorLedger")(
  function* (bg) {
    const report = yield* bg.writing((ctx) => {
      const rows = ctx.docs.decode<Doc<"cardEmbeddings">>(
        cardEmbeddings,
        ctx.docs.select(cardEmbeddings).limit(10_000).values()
      );
      const cardIds = new Set(
        ctx.vault
          .select({ id: cards.id })
          .from(cards)
          .all()
          .map((row) => row.id)
      );
      const counts = {
        exhausted: 0,
        lostJobs: 0,
        orphaned: 0,
        stuckDeletes: 0,
      };
      for (const row of rows) {
        if (row.pendingVectorDeleteAt !== undefined) {
          if (row.pendingVectorDeleteAt < ctx.now - LOST_EMBED_JOB_MS) {
            counts.stuckDeletes += 1;
          }
        } else if (!cardIds.has(row.cardId)) {
          counts.orphaned += 1;
        } else if (row.dueAt !== undefined) {
          if (row.dueAt < ctx.now - LOST_EMBED_JOB_MS) {
            counts.lostJobs += 1;
          }
        } else if (row.lastError !== undefined) {
          counts.exhausted += 1;
        }
      }
      return { ...counts, rows: rows.length };
    });
    const problems =
      report.exhausted +
      report.lostJobs +
      report.orphaned +
      report.stuckDeletes;
    const fields = { ...report, teakUserId: bg.teakUserId };
    yield* problems > 0
      ? Effect.logWarning("[sweep] vectors.ledger_problems_detected", fields)
      : Effect.log("[sweep] vectors.ledger_clean", fields);
  }
);

/** Objects newer than this aren't counted: their rows may still be coming. */
const ORPHAN_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const LINKED_PDF_CLAIM_LIVE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ORPHAN_LIST_PAGES = 200;

/** Every R2 key the vault's rows still hold (`pageSweepCards` and others). */
const referencedKeys = (ctx: WriteContext, userPrefix: string) => {
  const keys = new Set<string>();
  const add = (list: readonly (string | undefined | null)[]) => {
    for (const key of list) {
      if (key) {
        keys.add(key);
      }
    }
  };
  for (const card of ctx.docs.decode<Doc<"cards">>(
    cards,
    ctx.docs.select(cards).values()
  )) {
    add(cardStorageObjectKeys(card));
  }
  for (const session of ctx.docs.decode<Doc<"fileUploadSessions">>(
    fileUploadSessions,
    ctx.docs.select(fileUploadSessions).values()
  )) {
    add([session.sourceKey]);
  }
  for (const job of ctx.docs.decode<Doc<"importJobs">>(
    importJobs,
    ctx.docs.select(importJobs).values()
  )) {
    add([
      job.sourceKey,
      job.reportKey,
      ...importStagedPartKeys(userPrefix, job._id, job.stagedItems),
    ]);
  }
  for (const job of ctx.docs.decode<Doc<"exportJobs">>(
    exportJobs,
    ctx.docs.select(exportJobs).values()
  )) {
    if (job.artifactKey) {
      add([
        job.artifactKey,
        `${job.artifactKey}.checkpoint.json`,
        `${job.artifactKey}.result.json`,
      ]);
    }
  }
  for (const row of ctx.docs.decode<Doc<"linkedPdfs">>(
    linkedPdfs,
    ctx.docs.select(linkedPdfs).values()
  )) {
    if (
      (row.status === "pending" || row.status === "failed") &&
      row.updatedAt >= ctx.now - LINKED_PDF_CLAIM_LIVE_MS
    ) {
      add([row.fileKey]);
    }
  }
  return keys;
};

/**
 * `sweepOrphanedObjects` (the Core Worker's orphan sweep), for one account:
 * counts the objects under its R2 prefix that no row of its vault holds.
 * Report only.
 */
const sweepOrphanedObjects: VaultSweep = Effect.fn("sweeps.orphanedObjects")(
  function* (bg) {
    const userPrefix = importUserKeyPrefix(bg.env, bg.teakUserId);
    const referenced = yield* bg.writing((ctx) =>
      referencedKeys(ctx, userPrefix)
    );
    const cutoff = bg.now() - ORPHAN_GRACE_MS;
    const report = { orphanBytes: 0, orphanCount: 0, scannedObjects: 0 };
    let cursor: string | null = null;
    for (let page = 0; page < MAX_ORPHAN_LIST_PAGES; page += 1) {
      const after: string | null = cursor;
      const listed: Awaited<ReturnType<typeof listVaultObjects>> =
        yield* promised(() =>
          listVaultObjects(
            bg.env,
            bg.teakUserId,
            bg.env.R2_KEY_PREFIX ?? "",
            after
          )
        );
      for (const object of listed.objects) {
        report.scannedObjects += 1;
        if (!referenced.has(object.key) && object.lastModified <= cutoff) {
          report.orphanCount += 1;
          report.orphanBytes += object.size;
        }
      }
      cursor = listed.cursor;
      if (!cursor) {
        break;
      }
    }
    yield* Effect.log(
      "[sweep]",
      report.orphanCount > 0
        ? "storage.orphaned_objects_detected"
        : "storage.orphan_scan_clean",
      { ...report, teakUserId: bg.teakUserId }
    );
  }
);

/**
 * Every per-account task a sweep can name. Other domains add theirs here
 * (imports, exports, uploads, link pastes, receipts, the AI backfill).
 */
export const VAULT_SWEEPS: Record<string, VaultSweep> = {
  aiMetadataBackfill: (bg) => Effect.asVoid(promised(() => runAiBackfill(bg))),
  cleanupAbandonedImportUploads: (bg) =>
    Effect.asVoid(promised(() => expireAbandonedImportUploads(bg))),
  cleanupExpiredExports: (bg) =>
    Effect.asVoid(promised(() => cleanupExpiredExports(bg))),
  cleanupExpiredFolderRuleRuns: cleanUpFolderRuleRuns,
  cleanupExpiredUploadSessions: (bg) =>
    Effect.asVoid(expiredUploadSessionsCleanup(bg)),
  // `card/pasteLinks:sweepFinishedLinkPastes`.
  cleanupFinishedLinkPastes: (bg) =>
    pages(bg, (ctx) => sweepFinishedLinkPastes(ctx).more),
  // `inbound/ingest.ts:pruneReceipts`: Save by email's old receipts.
  cleanupInboundEmailReceipts: (bg) =>
    pages(bg, (ctx) => pruneInboundReceipts(ctx).hasMore),
  cleanupOldDeletedCards: cleanUpTrash,
  cleanupSemanticSearchCache: cleanUpSearchCaches,
  sweepOrphanedObjects,
  sweepVectorLedger,
  workflowDispatchWatchdog: watchOutbox,
};

/** Runs the named tasks in the vault, each on its own; the ones that failed. */
export const vaultSweeps = Effect.fn("vaultSweeps")(function* (
  bg: BackgroundContext,
  tasks: readonly string[]
) {
  const failed: string[] = [];
  for (const task of tasks) {
    const sweep = VAULT_SWEEPS[task];
    if (!sweep) {
      failed.push(task);
      continue;
    }
    yield* Effect.suspend(() => sweep(bg)).pipe(
      Effect.catchCause((cause) => {
        failed.push(task);
        return Effect.logError("[sweep] task failed").pipe(
          Effect.annotateLogs({ error: causeMessage(cause), task })
        );
      })
    );
  }
  return { failed };
});

/** `vaultSweeps` as a Promise. */
export const runVaultSweeps = (
  bg: BackgroundContext,
  tasks: readonly string[]
): Promise<{ failed: string[] }> => Effect.runPromise(vaultSweeps(bg, tasks));
