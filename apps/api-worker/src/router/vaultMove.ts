import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { SERVES_ACCOUNT_KEY } from "../background/context";
import { ACTIVE_IMPORT_STATUSES } from "../background/imports/constants";
import type { VaultDb } from "../reads/context";
import { ACTIVE_EXPORT_STATUSES } from "../reads/jobs/exports";
import {
  cardEmbeddings,
  cards,
  exportJobs,
  importJobs,
  linkPasteJobs,
  vaultMeta,
} from "../vault/schema";
import type { WriteContext } from "../writes/context";
import { queueCardProcessing } from "../writes/outbox";

// What a move (src/router/move.ts) does inside the account's vault. The vault
// keeps its own mark of being the account's source of truth
// (`serves_account` in `vault_meta`): background work asks it, and the copy
// tool's writes refuse once it is set, so a stray copy can never overwrite an
// account teak-api serves.

/** Marks the vault as its account's source of truth. */
export const markServesAccount = (vault: VaultDb, now: number) => {
  vault
    .insert(vaultMeta)
    .values({ key: SERVES_ACCOUNT_KEY, value: String(now) })
    .onConflictDoNothing()
    .run();
};

/**
 * The copied jobs still running on Convex: exports, imports and link pastes.
 * Their runs answer to Convex, which stands down once the account moves, so
 * a copy of one would stay active here for good. A move waits for them.
 */
export const activeJobs = (vault: VaultDb): string[] => [
  ...vault
    .select({ id: exportJobs.id })
    .from(exportJobs)
    .where(inArray(exportJobs.status, [...ACTIVE_EXPORT_STATUSES]))
    .all()
    .map((job) => `export:${job.id}`),
  ...vault
    .select({ id: importJobs.id })
    .from(importJobs)
    .where(inArray(importJobs.status, [...ACTIVE_IMPORT_STATUSES]))
    .all()
    .map((job) => `import:${job.id}`),
  ...vault
    .select({ id: linkPasteJobs.id })
    .from(linkPasteJobs)
    .where(eq(linkPasteJobs.status, "running"))
    .all()
    .map((job) => `linkPaste:${job.id}`),
];

/** Takes the mark back: a move that failed before it committed. */
export const unmarkServesAccount = (vault: VaultDb) => {
  vault.delete(vaultMeta).where(eq(vaultMeta.key, SERVES_ACCOUNT_KEY)).run();
};

/**
 * Clears the leases Convex's embedding job held on the rows the copy brought
 * over: a lease taken on Convex would hold a row here for up to 10 minutes
 * with no job here to finish it. Answers how many rows it freed.
 */
export const clearEmbeddingLeases = (vault: VaultDb): number =>
  vault
    .update(cardEmbeddings)
    .set({ leaseUntil: null })
    .where(sql`${cardEmbeddings.leaseUntil} IS NOT NULL`)
    .returning({ id: cardEmbeddings.id })
    .all().length;

/**
 * Cards whose processing was underway on Convex when the account moved: any
 * stage still pending or in progress, outside Trash. Convex's run for them
 * stands down once the account is marked moved, so their work starts over
 * here.
 */
export const unfinishedCardIds = (vault: VaultDb): string[] =>
  vault
    .select({ id: cards.id })
    .from(cards)
    .where(
      and(
        or(isNull(cards.isDeleted), eq(cards.isDeleted, false)),
        sql`EXISTS (SELECT 1 FROM json_each(${cards.processingStatus}) WHERE json_extract(value, '$.status') IN ('pending', 'in_progress'))`
      )
    )
    .all()
    .map((row) => row.id);

/** Starts each unfinished card's processing over (a new revision). */
export const restartUnfinishedCards = (ctx: WriteContext): string[] => {
  const restarted: string[] = [];
  for (const cardId of unfinishedCardIds(ctx.vault)) {
    if (queueCardProcessing(ctx, cardId)) {
      restarted.push(cardId);
    }
  }
  return restarted;
};
