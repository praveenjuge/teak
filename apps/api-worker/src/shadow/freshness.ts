import type { CopyReport } from "../copy/copyAccount";
import { CopyRefusedError } from "../copy/copyAccount";
import { copyRefusal, copySourceConfig } from "../copy/run";
import type { Env } from "../env";
import type { RunCopy } from "../internal";
import { accountBackend } from "../router/accounts";

// Keeping a shadowed account's copy recent enough to compare against. The
// vault holds Convex as of its latest copy, and a read of anything the
// account changed since compares `stale`. A cron (wrangler.jsonc) copies the
// account again once it has written and then been quiet for a while, so a
// copy never lands in the middle of a burst of saves and their processing,
// and at least daily for what changes without a request through the edge
// (save by email, background jobs). An account the edge stopped shadowing
// stops being copied after two quiet days.

/** How long after its last write an account counts as settled. */
export const SHADOW_QUIET_MS = 10 * 60_000;
/** The oldest a copy may get, writes or not. */
export const SHADOW_MAX_COPY_AGE_MS = 24 * 60 * 60_000;
/** How long after a failed copy the next one is tried. */
export const SHADOW_FAILED_RETRY_MS = 60 * 60_000;
/** A copy that hasn't ended in this long is taken as dead. */
export const SHADOW_COPY_TIMEOUT_MS = 30 * 60_000;
/** An account with no shadow activity in this long isn't copied. */
export const SHADOW_IDLE_MS = 48 * 60 * 60_000;
/** How long shadow comparisons are kept, for the gate's review. */
export const SHADOW_RETENTION_MS = 30 * 24 * 60 * 60_000;

/** A copy is already running for the account: one copy runs at a time. */
export class CopyRunningError extends Error {
  constructor() {
    super("A copy of this account is already running");
    this.name = "CopyRunningError";
  }
}

interface AccountRow {
  copy_finished_at: number | null;
  copy_ok: number | null;
  copy_started_at: number | null;
  last_activity_at: number | null;
  last_write_at: number | null;
  teak_user_id: string;
}

/** Whether an account's copy should run now. */
export const copyDue = (row: AccountRow, now: number): boolean => {
  const activity = Math.max(row.last_activity_at ?? 0, row.last_write_at ?? 0);
  if (now - activity > SHADOW_IDLE_MS) {
    return false;
  }
  const started = row.copy_started_at;
  if (started === null) {
    return true;
  }
  const finishedAt =
    row.copy_finished_at !== null && row.copy_finished_at >= started
      ? row.copy_finished_at
      : null;
  if (finishedAt === null && now - started < SHADOW_COPY_TIMEOUT_MS) {
    return false;
  }
  const lastWrite = row.last_write_at;
  const settledAfterWrite =
    lastWrite !== null &&
    lastWrite >= started &&
    now - lastWrite >= SHADOW_QUIET_MS;
  // A copy that failed, ended with tables unequal, or never ended (it timed
  // out) is tried again an hour after it ended or started, not on every run.
  const quiet = lastWrite === null || now - lastWrite >= SHADOW_QUIET_MS;
  const failed =
    (finishedAt === null || row.copy_ok !== 1) &&
    quiet &&
    now - (finishedAt ?? started) >= SHADOW_FAILED_RETRY_MS;
  return failed || settledAfterWrite || now - started >= SHADOW_MAX_COPY_AGE_MS;
};

/** Copies every shadowed account whose copy is due, one after another. */
export const refreshShadowCopies = async (
  env: Env,
  runCopy: RunCopy,
  now: () => number = Date.now
): Promise<string[]> => {
  const source = copySourceConfig(env);
  if (!source) {
    return [];
  }
  const db = env.GLOBAL_DB;
  await db
    .prepare("DELETE FROM shadow_reads WHERE at < ?")
    .bind(now() - SHADOW_RETENTION_MS)
    .run();
  const { results } = await db
    .prepare(
      "SELECT a.teak_user_id, a.last_write_at, a.copy_started_at, a.copy_finished_at, a.copy_ok, (SELECT max(r.at) FROM shadow_reads r WHERE r.teak_user_id = a.teak_user_id) AS last_activity_at FROM shadow_accounts a"
    )
    .all<AccountRow>();
  const copied: string[] = [];
  for (const row of results) {
    if (!copyDue(row, now())) {
      continue;
    }
    // Only an account Convex still serves: once one moves (or while it
    // does), its vault is its own, and a copy would rewrite it from Convex.
    // `runAccountCopy` and the vault refuse such a copy too.
    const backend = await accountBackend(db, row.teak_user_id);
    if (backend !== null && backend !== "convex") {
      continue;
    }
    try {
      await copyAndRecord(env, source, runCopy, row.teak_user_id, now);
      copied.push(row.teak_user_id);
    } catch {
      // Recorded in shadow_accounts; the next run tries again.
    }
  }
  return copied;
};

/**
 * Copies one account and records when the copy started and ended in
 * `shadow_accounts`, which shadow reads compare against: the vault holds
 * Convex as of the start. Used by the cron and the `/internal` copy route.
 */
export const copyAndRecord = async (
  env: Env,
  source: { secret: string; siteUrl: string },
  runCopy: RunCopy,
  teakUserId: string,
  now: () => number = Date.now,
  options: { moveId?: string } = {}
): Promise<CopyReport> => {
  const db = env.GLOBAL_DB;
  // Never for an account teak-api serves (src/copy/run.ts): refused before
  // it takes the lease, so its state is left as it is.
  const refusal = await copyRefusal(db, teakUserId, options.moveId);
  if (refusal) {
    throw new CopyRefusedError(refusal);
  }
  const startedAt = now();
  // A lease: the copy starts only when none is running (or one stopped
  // answering past the timeout), and only the copy that holds it records
  // its end, so a late copy never overwrites a newer one's state. Until it
  // ends, the account has no successful copy on record.
  await db
    .prepare(
      "INSERT INTO shadow_accounts (teak_user_id) VALUES (?) ON CONFLICT (teak_user_id) DO NOTHING"
    )
    .bind(teakUserId)
    .run();
  const claimed = await db
    .prepare(
      "UPDATE shadow_accounts SET copy_started_at = ?, copy_finished_at = NULL, copy_ok = NULL, copy_error = NULL WHERE teak_user_id = ? AND (copy_started_at IS NULL OR copy_finished_at >= copy_started_at OR copy_started_at < ?)"
    )
    .bind(startedAt, teakUserId, startedAt - SHADOW_COPY_TIMEOUT_MS)
    .run();
  if (claimed.meta.changes !== 1) {
    throw new CopyRunningError();
  }
  let report: CopyReport | null = null;
  let error: string | null = null;
  try {
    report = await runCopy(env, source, teakUserId, options);
    if (!report.ok) {
      const differing = report.tables.filter((table) => !table.ok);
      error = `tables differ: ${differing.map((table) => table.table).join(", ")}`;
    }
  } catch (failure) {
    error = failure instanceof Error ? failure.message : String(failure);
  }
  await db
    .prepare(
      "UPDATE shadow_accounts SET copy_finished_at = ?, copy_ok = ?, copy_error = ? WHERE teak_user_id = ? AND copy_started_at = ?"
    )
    .bind(now(), report?.ok ? 1 : 0, error, teakUserId, startedAt)
    .run();
  console.log("[shadow] copied", {
    teakUserId,
    ok: report?.ok ?? false,
    error,
    ms: now() - startedAt,
  });
  if (!report) {
    throw new Error(error ?? "the copy failed");
  }
  return report;
};
