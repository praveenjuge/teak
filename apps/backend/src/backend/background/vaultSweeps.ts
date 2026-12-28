import { TRASH_RETENTION_MS } from "@teak/shared/constants";
import { Effect } from "effect";
import {
  listVaultObjects,
  type VaultObjectsPage,
} from "../../ops/coreBackground";
import { pruneInboundReceipts } from "../../email/ingest";
import { opCause } from "../../ops/opFailure";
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
import { dropExpiredKeys } from "../cards/v1/idempotency";
import type { Doc } from "../documents/model";
import type { ReadError } from "../reads/appApi";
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
} from "../vault/schema";
import { lt, sql, whereClause } from "../vault/sqlExpr";
import { vaultQuery, vaultRows } from "../vault/vaultSql";
import type { WriteContext } from "../writes/context";
import type { VaultWork } from "../writes/run";
import { causeMessage } from "./causeMessage";
import type { BackgroundContext } from "./context";
import { sweepSavedLinks } from "./links/linkSweep";
import { sweepFinishedLinkPastes } from "./links/pasteLinks";
import { retryFailedLinks } from "./links/retryLinks";

// The periodic work each vault does for its own account: a sweep
// (src/backend/background/sweeps.ts) calls the vault with the tasks due. Each task pages through its rows a write at a
// time, so one bad row never stops the rest, and reads nothing outside the
// vault but `CORE`.

export type VaultSweep = (
  bg: BackgroundContext
) => Effect.Effect<void, unknown>;

const SWEEP_BATCH = 100;
const MAX_SWEEP_WRITES = 50;

const pages = Effect.fnUntraced(function* (
  bg: BackgroundContext,
  page: VaultWork<boolean, ReadError>
) {
  for (let written = 0; written < MAX_SWEEP_WRITES; written += 1) {
    if (!(yield* bg.writing(page))) {
      return;
    }
  }
});

const cleanUpTrash: VaultSweep = Effect.fn("sweeps.trash")(function* (bg) {
  const cutoff = bg.now() - TRASH_RETENTION_MS;
  const due = yield* bg.writing((ctx) =>
    vaultRows<{ id: string }>(
      ctx.vault.sql<{
        id: string;
      }>`SELECT id FROM cards WHERE is_deleted = 1 AND deleted_at IS NOT NULL AND deleted_at < ${cutoff} LIMIT ${SWEEP_BATCH * MAX_SWEEP_WRITES}`
    )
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

const cleanUpSearchCaches: VaultSweep = Effect.fn("sweeps.searchCaches")(
  function* (bg) {
    for (const table of [semanticSearchResults, searchRelevanceResults]) {
      yield* pages(
        bg,
        Effect.fnUntraced(function* (ctx) {
          const expired = yield* vaultQuery<{ id: string }>(
            ctx.vault,
            sql`SELECT ${table.id} AS "id" FROM ${table} ${whereClause(lt(table.expiresAt, ctx.now))} LIMIT ${SWEEP_BATCH}`
          );
          for (const { id } of expired) {
            yield* ctx.docs.delete(table, id);
          }
          return expired.length === SWEEP_BATCH;
        })
      );
    }
  }
);

const FOLDER_RULE_RUN_STALL_MS = 60 * 60 * 1000;
const FOLDER_RULE_CLEANUP_BATCH_SIZE = 100;

const cleanUpFolderRuleRuns: VaultSweep = (bg) =>
  pages(
    bg,
    Effect.fnUntraced(function* (ctx) {
      const runs = yield* ctx.docs.all<Doc<"folderRuleRuns">>(
        folderRuleRuns,
        ctx.docs.sql`WHERE expires_at < ${ctx.now} LIMIT 10`
      );
      let rowsLeft = false;
      for (const run of runs) {
        if (
          (run.status === "running" || run.status === "undoing") &&
          ctx.now - run.updatedAt < FOLDER_RULE_RUN_STALL_MS
        ) {
          yield* ctx.docs.patch(folderRuleRuns, run.id, {
            expiresAt: ctx.now + FOLDER_RULE_RUN_STALL_MS,
          });
          continue;
        }
        const changes = yield* vaultRows<{ id: string }>(
          ctx.vault.sql<{
            id: string;
          }>`SELECT id FROM folder_rule_run_changes WHERE run_id = ${run.id} LIMIT ${FOLDER_RULE_CLEANUP_BATCH_SIZE}`
        );
        for (const change of changes) {
          yield* ctx.docs.delete(folderRuleRunChanges, change.id);
        }
        if (changes.length < FOLDER_RULE_CLEANUP_BATCH_SIZE) {
          yield* ctx.docs.delete(folderRuleRuns, run.id);
        } else {
          rowsLeft = true;
        }
      }
      return runs.length === 10 || rowsLeft;
    })
  );

const PENDING_STALL_MS = 15 * 60 * 1000;

const watchOutbox: VaultSweep = Effect.fn("sweeps.outboxWatch")(function* (bg) {
  const stalled = yield* bg.writing(
    Effect.fnUntraced(function* (ctx) {
      return (yield* vaultRows<{ id: string }>(
        ctx.vault.sql<{
          id: string;
        }>`SELECT id FROM workflow_dispatches WHERE state = ${"pending"} AND not_before < ${ctx.now - PENDING_STALL_MS} LIMIT 100`
      )).length;
    })
  );
  if (stalled > 0) {
    yield* Effect.logError("[sweep] workflow_dispatch_stalled", {
      stalledPending: stalled,
      teakUserId: bg.teakUserId,
    });
  }
});

const LOST_EMBED_JOB_MS = 60 * 60 * 1000;

const sweepVectorLedger: VaultSweep = Effect.fn("sweeps.vectorLedger")(
  function* (bg) {
    const report = yield* bg.writing(
      Effect.fnUntraced(function* (ctx) {
        const rows = yield* ctx.docs.all<Doc<"cardEmbeddings">>(
          cardEmbeddings,
          ctx.docs.sql`LIMIT ${10_000}`
        );
        const cardIds = new Set(
          (yield* vaultRows<{ id: string }>(
            ctx.vault.sql<{ id: string }>`SELECT id FROM cards`
          )).map((row) => row.id)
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
      })
    );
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

const ORPHAN_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const LINKED_PDF_CLAIM_LIVE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ORPHAN_LIST_PAGES = 200;

const referencedKeys = Effect.fnUntraced(function* (
  ctx: WriteContext,
  userPrefix: string
) {
  const keys = new Set<string>();
  const add = (list: readonly (string | undefined | null)[]) => {
    for (const key of list) {
      if (key) {
        keys.add(key);
      }
    }
  };
  for (const card of yield* ctx.docs.all<Doc<"cards">>(cards)) {
    add(cardStorageObjectKeys(card));
  }
  for (const session of yield* ctx.docs.all<Doc<"fileUploadSessions">>(
    fileUploadSessions
  )) {
    add([session.sourceKey]);
  }
  for (const job of yield* ctx.docs.all<Doc<"importJobs">>(importJobs)) {
    add([
      job.sourceKey,
      job.reportKey,
      ...importStagedPartKeys(userPrefix, job.id, job.stagedItems),
    ]);
  }
  for (const job of yield* ctx.docs.all<Doc<"exportJobs">>(exportJobs)) {
    if (job.artifactKey) {
      add([
        job.artifactKey,
        `${job.artifactKey}.checkpoint.json`,
        `${job.artifactKey}.result.json`,
      ]);
    }
  }
  for (const row of yield* ctx.docs.all<Doc<"linkedPdfs">>(linkedPdfs)) {
    if (
      (row.status === "pending" || row.status === "failed") &&
      row.updatedAt >= ctx.now - LINKED_PDF_CLAIM_LIVE_MS
    ) {
      add([row.fileKey]);
    }
  }
  return keys;
});

/**
 * `sweepOrphanedObjects` (the orphan sweep), for one account:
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
      const listed: VaultObjectsPage = yield* listVaultObjects(
        bg.env,
        bg.teakUserId,
        bg.env.R2_KEY_PREFIX ?? "",
        after
      ).pipe(Effect.mapError(opCause));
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

export const VAULT_SWEEPS: Record<string, VaultSweep> = {
  aiMetadataBackfill: runAiBackfill,
  cleanupAbandonedImportUploads: (bg) =>
    Effect.asVoid(expireAbandonedImportUploads(bg)),
  cleanupExpiredExports: (bg) => Effect.asVoid(cleanupExpiredExports(bg)),
  cleanupExpiredFolderRuleRuns: cleanUpFolderRuleRuns,
  cleanupExpiredUploadSessions: (bg) =>
    Effect.asVoid(expiredUploadSessionsCleanup(bg)),
  cleanupFinishedLinkPastes: (bg) =>
    pages(
      bg,
      Effect.fnUntraced(function* (ctx) {
        return (yield* sweepFinishedLinkPastes(ctx)).more;
      })
    ),
  cleanupIdempotencyKeys: (bg) =>
    bg.writing((ctx) => dropExpiredKeys(ctx.vault, ctx.now)),
  cleanupInboundEmailReceipts: (bg) =>
    pages(
      bg,
      Effect.fnUntraced(function* (ctx) {
        return (yield* pruneInboundReceipts(ctx)).hasMore;
      })
    ),
  cleanupOldDeletedCards: cleanUpTrash,
  cleanupSemanticSearchCache: cleanUpSearchCaches,
  retryFailedLinks: (bg) => Effect.asVoid(bg.writing(retryFailedLinks)),
  sweepOrphanedObjects,
  sweepVectorLedger,
  workflowDispatchWatchdog: watchOutbox,
  // Last: it waits on other people's sites.
  sweepSavedLinks: (bg) => Effect.asVoid(sweepSavedLinks(bg)),
};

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
