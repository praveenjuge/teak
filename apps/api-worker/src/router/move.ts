import {
  ACCOUNT_ROUTE_CACHE_MS,
  parseFilesKeyPrefix,
  vectorNamespaceForUser,
} from "@teak/files-protocol";
import type { Digest } from "../copy/codec";
import { type CopyReport, sourceDigests } from "../copy/copyAccount";
import { convexCopySource } from "../copy/run";
import type { Env } from "../env";
import type { RunCopy } from "../internal";
import { CopyRunningError, copyAndRecord } from "../shadow/freshness";
import { vaultFor } from "../vault/userVault";
import { readAccount, registerAccount, setAccountBackend } from "./accounts";
import {
  type ConvexMoveFacts,
  type ConvexSource,
  convexMoveFacts,
  restartConvexCards,
  setConvexMoved,
} from "./convex";

// The move job: hands one account from Convex to teak-api.
//
//  0. copy once while Convex still serves it, so the routing table can
//     find the account by its API keys and email sender once it is held
//     (those rows live in the copy), and the held copy has little to do
//  1. mark it `moving`: the edge answers its requests 503 (retry)
//  2. wait out the edge's route cache; a Convex workflow still running for
//     the account is left to the revision guard (step 7)
//  3. check both backends name its stored objects and vectors the same way,
//     then fence Convex: its moved marker refuses old builds that call it
//     directly ("Update Teak") and stands its background work down, so
//     nothing changes Convex while it is copied. Copy until a pass changes
//     nothing (at most three), each pass checked by count and hash
//  4. mark the vault as the account's own (copies refuse from now on) and
//     clear the embedding leases Convex held
//  5. set the row to `cloudflare` (the commit) and wait out the route cache
//     again; compare Convex's tables now with the last copy, and log any
//     drift
//  6. confirm Convex's moved marker and copy it to the D1 owner row (a
//     rerun after a failure may find it unset)
//  7. start over, on teak-api, every card whose processing was underway
//
// A failure before the commit takes Convex's marker back, sets the row back
// to `convex`, has Convex start over the cards its fenced background work
// left unfinished, and leaves the vault as it is, for inspection. After the commit nothing rolls back: a
// rerun of the same account finishes what is left. Every step is logged in
// D1 `account_move_steps`, under the run's row in `account_moves`.

/** A little longer than the edge keeps a route. */
export const ROUTE_SETTLE_MS = ACCOUNT_ROUTE_CACHE_MS + 5000;
const MAX_COPY_PASSES = 3;
/** Convex's `restartUnfinishedCards` takes at most this many cards a call. */
const RESTART_BATCH = 100;
/** A run whose last step is older than this died; a new run may take over. */
export const STALE_MOVE_MS = 10 * 60_000;
const COPY_BUSY_RETRIES = 6;
const COPY_BUSY_WAIT_MS = 10_000;

export interface MoveVault {
  activeJobs: () => Promise<string[]>;
  finishMove: (teakUserId: string) => Promise<{ restarted: string[] }>;
  releaseAccount: () => Promise<void>;
  takeAccount: (teakUserId: string) => Promise<{ leasesCleared: number }>;
  unfinishedCards: () => Promise<string[]>;
}

export interface MoveDeps {
  convex: {
    digests: (teakUserId: string) => Promise<Map<string, Digest>>;
    moveFacts: (teakUserId: string) => Promise<ConvexMoveFacts | null>;
    restartCards: (teakUserId: string, cardIds: string[]) => Promise<string[]>;
    setMoved: (
      teakUserId: string,
      moved: boolean
    ) => Promise<{ movedToCloudflareAt: number | null }>;
  };
  /**
   * One checked copy pass: as the move holding the account, or (`null`)
   * the warm-up before it holds it.
   */
  copy: (teakUserId: string, moveId: string | null) => Promise<CopyReport>;
  db: D1Database;
  now: () => number;
  /** This deployment's `R2_KEY_PREFIX`. */
  r2KeyPrefix: string | undefined;
  settleMs: number;
  sleep: (ms: number) => Promise<void>;
  vault: (teakUserId: string) => MoveVault;
}

export type MoveOutcome = "moved" | "rolled_back" | "failed";

export interface MoveStep {
  detail?: unknown;
  outcome: "ok" | "failed" | "skipped";
  step: string;
}

export interface MoveResult {
  error: string | null;
  moveId: string;
  outcome: MoveOutcome;
  steps: MoveStep[];
  teakUserId: string;
}

/** A check that failed: the move stops (and, while it holds the account, rolls back). */
class MoveStopped extends Error {
  override readonly name = "MoveStopped";
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The wiring for a real move, from teak-api's own bindings. */
export const moveDeps = (
  env: Env,
  source: ConvexSource,
  runCopy: RunCopy
): MoveDeps => ({
  convex: {
    digests: (teakUserId) =>
      sourceDigests({ source: convexCopySource(source), userId: teakUserId }),
    moveFacts: (teakUserId) => convexMoveFacts(source, teakUserId),
    restartCards: (teakUserId, cardIds) =>
      restartConvexCards(source, teakUserId, cardIds),
    setMoved: (teakUserId, moved) => setConvexMoved(source, teakUserId, moved),
  },
  copy: (teakUserId, moveId) =>
    copyAndRecord(env, source, runCopy, teakUserId, Date.now, {
      moveId: moveId ?? undefined,
    }),
  db: env.GLOBAL_DB,
  now: Date.now,
  r2KeyPrefix: env.R2_KEY_PREFIX,
  settleMs: ROUTE_SETTLE_MS,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  vault: (teakUserId) => {
    const vault = vaultFor(env, teakUserId);
    return {
      finishMove: (id) => vault.finishMove(id),
      activeJobs: () => vault.activeJobs(),
      releaseAccount: () => vault.releaseAccount(),
      unfinishedCards: () => vault.unfinishedCards(),
      takeAccount: (id) => vault.takeAccount(id),
    };
  },
});

/** Records the run's steps in D1 and keeps its heartbeat. */
const moveLog = (deps: MoveDeps, moveId: string) => {
  const steps: MoveStep[] = [];
  const record = async (entry: MoveStep) => {
    steps.push(entry);
    const at = deps.now();
    console.log("[move]", { moveId, ...entry });
    await deps.db.batch([
      deps.db
        .prepare(
          "INSERT INTO account_move_steps (move_id, step, outcome, detail, at) VALUES (?, ?, ?, ?, ?)"
        )
        .bind(
          moveId,
          entry.step,
          entry.outcome,
          entry.detail === undefined ? null : JSON.stringify(entry.detail),
          at
        ),
      deps.db
        .prepare("UPDATE account_moves SET heartbeat_at = ? WHERE id = ?")
        .bind(at, moveId),
    ]);
  };
  return { record, steps };
};

/**
 * Takes the account for this run: from `convex`, or from a `moving` run that
 * died (no step for `STALE_MOVE_MS`), which is marked failed. Answers
 * whether it took it.
 */
const claimAccount = async (
  deps: MoveDeps,
  teakUserId: string,
  moveId: string
): Promise<boolean> => {
  const now = deps.now();
  const live = now - STALE_MOVE_MS;
  const result = await deps.db
    .prepare(
      "UPDATE accounts SET backend = 'moving', move_id = ?, updated_at = ? WHERE teak_user_id = ? AND (backend = 'convex' OR (backend = 'moving' AND NOT EXISTS (SELECT 1 FROM account_moves m WHERE m.id = accounts.move_id AND m.outcome = 'running' AND m.heartbeat_at > ?)))"
    )
    .bind(moveId, now, teakUserId, live)
    .run();
  if (result.meta.changes !== 1) {
    return false;
  }
  await deps.db
    .prepare(
      "UPDATE account_moves SET outcome = 'failed', finished_at = ?, error = 'a later run took over' WHERE teak_user_id = ? AND outcome = 'running' AND id != ?"
    )
    .bind(now, teakUserId, moveId)
    .run();
  return true;
};

/** Step 3's first half: both backends must share the account's objects and vectors. */
const checkStorage = (
  deps: MoveDeps,
  teakUserId: string,
  facts: ConvexMoveFacts
) => {
  const prefix = parseFilesKeyPrefix(deps.r2KeyPrefix);
  const namespace = vectorNamespaceForUser(`${prefix}${teakUserId}`);
  const detail = {
    convex: {
      filesKeyPrefix: facts.filesKeyPrefix,
      vectorNamespace: facts.vectorNamespace,
    },
    teakApi: { filesKeyPrefix: prefix, vectorNamespace: namespace },
  };
  const same =
    facts.filesKeyPrefix === prefix && facts.vectorNamespace === namespace;
  return { detail, same };
};

const copyPass = async (
  deps: MoveDeps,
  teakUserId: string,
  moveId: string | null
) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await deps.copy(teakUserId, moveId);
    } catch (error) {
      // A shadow refresh holds the copy lease; it ends within minutes.
      if (
        !(error instanceof CopyRunningError) ||
        attempt >= COPY_BUSY_RETRIES
      ) {
        throw error;
      }
      await deps.sleep(COPY_BUSY_WAIT_MS);
    }
  }
};

/**
 * An export, import or link paste running on Convex can't move: its run
 * answers to Convex. The move waits until each finishes; checked on the
 * warm-up copy (nothing held yet) and on the last held copy (Convex fenced,
 * so nothing new starts).
 */
const checkJobs = async (
  deps: MoveDeps,
  log: ReturnType<typeof moveLog>,
  teakUserId: string
) => {
  const active = await deps.vault(teakUserId).activeJobs();
  await log.record({
    step: "check_jobs",
    outcome: active.length ? "failed" : "ok",
    detail: { active: active.slice(0, 20) },
  });
  if (active.length) {
    throw new MoveStopped(
      "An export, import or link paste is still running; move the account once it finishes"
    );
  }
};

const passSummary = (pass: number, report: CopyReport) => ({
  pass,
  ok: report.ok,
  written: report.tables.reduce((sum, table) => sum + table.written, 0),
  removed: report.tables.reduce((sum, table) => sum + table.removed, 0),
  differing: report.tables.filter((t) => !t.ok).map((t) => t.table),
  searchIndexes: report.searchIndexes,
});

/** Steps 1 to 4, holding the account `moving`. Answers the last copy. */
const prepareMove = async (
  deps: MoveDeps,
  log: ReturnType<typeof moveLog>,
  teakUserId: string,
  moveId: string,
  facts: ConvexMoveFacts
): Promise<CopyReport> => {
  await deps.sleep(deps.settleMs);
  await log.record({
    step: "settle",
    outcome: "ok",
    detail: { ms: deps.settleMs },
  });

  const storage = checkStorage(deps, teakUserId, facts);
  await log.record({
    step: "check_storage",
    outcome: storage.same ? "ok" : "failed",
    detail: storage.detail,
  });
  if (!storage.same) {
    throw new MoveStopped(
      "Convex and teak-api name the account's objects or vectors differently"
    );
  }

  const fence = await deps.convex.setMoved(teakUserId, true);
  await log.record({ step: "fence_convex", outcome: "ok", detail: fence });

  let last: CopyReport | null = null;
  for (let pass = 1; pass <= MAX_COPY_PASSES; pass += 1) {
    last = await copyPass(deps, teakUserId, moveId);
    const summary = passSummary(pass, last);
    await log.record({
      step: "copy",
      outcome: last.ok ? "ok" : "failed",
      detail: summary,
    });
    if (!last.ok) {
      throw new MoveStopped(
        `copy pass ${pass} doesn't match Convex: ${summary.differing.join(", ") || "search indexes"}`
      );
    }
    if (summary.written === 0 && summary.removed === 0) {
      break;
    }
  }

  await checkJobs(deps, log, teakUserId);

  // A later run may have taken the account over while a pass ran long.
  const held = await readAccount(deps.db, teakUserId);
  if (!(held?.backend === "moving" && held.move_id === moveId)) {
    throw new MoveStopped("A later move took the account over");
  }
  const taken = await deps.vault(teakUserId).takeAccount(teakUserId);
  await log.record({ step: "take_vault", outcome: "ok", detail: taken });
  return last as CopyReport;
};

/** Steps 5 (after the commit) to 7. Safe to run again. */
const finishMove = async (
  deps: MoveDeps,
  log: ReturnType<typeof moveLog>,
  teakUserId: string,
  lastCopy: CopyReport | null
) => {
  await deps.sleep(deps.settleMs);
  await log.record({
    step: "settle",
    outcome: "ok",
    detail: { ms: deps.settleMs },
  });

  // Before the marker, which changes Convex's owner row: any other
  // difference is Convex's background work since the last copy.
  if (lastCopy) {
    const now = await deps.convex.digests(teakUserId);
    const drift = lastCopy.tables
      .filter((table) => {
        const digest = now.get(table.table);
        return !(
          digest &&
          digest.count === table.source.count &&
          digest.hash === table.source.hash
        );
      })
      .map((table) => ({
        table: table.table,
        copied: table.source,
        convex: now.get(table.table) ?? null,
      }));
    if (drift.length) {
      console.warn("[move] Convex changed after the last copy", {
        teakUserId,
        drift,
      });
    }
    await log.record({ step: "audit", outcome: "ok", detail: { drift } });
  } else {
    await log.record({
      step: "audit",
      outcome: "skipped",
      detail: { reason: "a rerun has no copy to compare" },
    });
  }

  // The fence set it before the copies, so the copied owner row carries it
  // already; a rerun after a rolled-back fence sets it here.
  const { movedToCloudflareAt } = await deps.convex.setMoved(teakUserId, true);
  await deps.db
    .prepare(
      "UPDATE users SET moved_to_cloudflare_at = ? WHERE teak_user_id = ?"
    )
    .bind(movedToCloudflareAt, teakUserId)
    .run();
  await log.record({
    step: "convex_marker",
    outcome: "ok",
    detail: { movedToCloudflareAt },
  });

  const { restarted } = await deps.vault(teakUserId).finishMove(teakUserId);
  await log.record({
    step: "restart_cards",
    outcome: "ok",
    detail: { count: restarted.length, cardIds: restarted.slice(0, 50) },
  });
};

const finish = async (
  deps: MoveDeps,
  moveId: string,
  outcome: MoveOutcome,
  error: string | null
) => {
  await deps.db
    .prepare(
      "UPDATE account_moves SET outcome = ?, finished_at = ?, error = ? WHERE id = ?"
    )
    .bind(outcome, deps.now(), error, moveId)
    .run();
};

/** Moves one account from Convex to teak-api, or finishes a move that committed. */
export const moveAccount = async (
  deps: MoveDeps,
  teakUserId: string
): Promise<MoveResult> => {
  const moveId = crypto.randomUUID();
  const startedAt = deps.now();
  await deps.db
    .prepare(
      "INSERT INTO account_moves (id, teak_user_id, started_at, heartbeat_at, outcome) VALUES (?, ?, ?, ?, 'running')"
    )
    .bind(moveId, teakUserId, startedAt, startedAt)
    .run();
  const log = moveLog(deps, moveId);
  const result = (outcome: MoveOutcome, error: string | null): MoveResult => ({
    error,
    moveId,
    outcome,
    steps: log.steps,
    teakUserId,
  });

  // Not yet holding the account: a failure here changes nothing.
  let facts: ConvexMoveFacts | null;
  try {
    const row = await readAccount(deps.db, teakUserId);
    if (row?.backend === "cloudflare") {
      await log.record({
        step: "resume",
        outcome: "ok",
        detail: { reason: "the account is on teak-api; finishing its move" },
      });
      await finishMove(deps, log, teakUserId, null);
      await finish(deps, moveId, "moved", null);
      return result("moved", null);
    }
    facts = await deps.convex.moveFacts(teakUserId);
    if (!facts) {
      throw new MoveStopped("Convex has no such account");
    }
    // A run taking over from one that died may find its fence in place.
    if (facts.moved && row?.backend !== "moving") {
      throw new MoveStopped(
        "Convex marks the account moved, but the routing table doesn't"
      );
    }
    if (!row) {
      await registerAccount(deps.db, {
        backend: "convex",
        teakUserId,
        workosUserId: facts.workosUserId,
      });
    }
    // Writes still land on Convex during this pass, so a difference is
    // expected; the held passes check the copy. A run taking over from one
    // that died finds the account held, and that run already copied it.
    if (row?.backend !== "moving") {
      const { written, removed } = passSummary(
        0,
        await copyPass(deps, teakUserId, null)
      );
      await log.record({
        step: "precopy",
        outcome: "ok",
        detail: { written, removed },
      });
      await checkJobs(deps, log, teakUserId);
    }
    if (!(await claimAccount(deps, teakUserId, moveId))) {
      throw new MoveStopped("Another move holds the account");
    }
    await log.record({ step: "mark_moving", outcome: "ok" });
  } catch (error) {
    await log
      .record({
        step: "start",
        outcome: "failed",
        detail: { error: message(error) },
      })
      .catch(() => undefined);
    await finish(deps, moveId, "failed", message(error));
    return result("failed", message(error));
  }

  // Holding it `moving`: a failure here hands it back to Convex.
  let lastCopy: CopyReport;
  try {
    lastCopy = await prepareMove(deps, log, teakUserId, moveId, facts);
    const committed = await setAccountBackend(deps.db, teakUserId, {
      from: ["moving"],
      moveId,
      to: "cloudflare",
      holder: null,
    });
    if (!committed) {
      throw new MoveStopped("The account's row changed during the move");
    }
  } catch (error) {
    await rollBack(deps, log, teakUserId, moveId, error);
    await finish(deps, moveId, "rolled_back", message(error));
    return result("rolled_back", message(error));
  }

  // Committed: teak-api serves the account and its vault stays marked. A
  // failure from here on, logging the commit included, is finished by a
  // rerun.
  try {
    await log.record({ step: "commit", outcome: "ok" });
    await finishMove(deps, log, teakUserId, lastCopy);
  } catch (error) {
    await log
      .record({
        step: "finish",
        outcome: "failed",
        detail: { error: message(error) },
      })
      .catch(() => undefined);
    await finish(deps, moveId, "failed", message(error));
    return result("failed", message(error));
  }
  await finish(deps, moveId, "moved", null);
  return result("moved", null);
};

/** Hands a held account back to Convex, unfenced; the vault stays as it is. */
const rollBack = async (
  deps: MoveDeps,
  log: ReturnType<typeof moveLog>,
  teakUserId: string,
  moveId: string,
  cause: unknown
) => {
  const detail: Record<string, unknown> = { cause: message(cause) };
  // A run whose step outlasted `STALE_MOVE_MS` may have lost the account to
  // a later run, which may have committed it: then the vault, Convex's fence
  // and the row are that run's, and nothing here may touch them.
  const row = await readAccount(deps.db, teakUserId).catch(() => null);
  if (!(row?.backend === "moving" && row.move_id === moveId)) {
    detail.heldBy = row ? { backend: row.backend, moveId: row.move_id } : null;
    await log
      .record({ step: "rollback", outcome: "skipped", detail })
      .catch(() => undefined);
    return;
  }
  try {
    await deps.vault(teakUserId).releaseAccount();
  } catch (error) {
    detail.release = message(error);
  }
  // Before the row: an account back on `convex` must find Convex serving it.
  // If Convex can't take the marker back, the account stays `moving` (its
  // requests answer "try again") for a rerun to take over, rather than going
  // to a Convex that refuses it.
  detail.unfenced = await deps.convex
    .setMoved(teakUserId, false)
    .then(() => true)
    .catch((error: unknown) => message(error));
  detail.backToConvex =
    detail.unfenced === true &&
    (await setAccountBackend(deps.db, teakUserId, {
      from: ["moving"],
      moveId,
      to: "convex",
      holder: null,
    }).catch((error: unknown) => message(error)));
  // While fenced, Convex's background work stood down, so a card it was
  // processing was left half done. The copy names the cards unfinished;
  // Convex starts over those that still are.
  if (
    detail.backToConvex === true &&
    log.steps.some((step) => step.step === "fence_convex")
  ) {
    detail.restarted = await restartOnConvex(deps, teakUserId).catch(
      (error: unknown) => message(error)
    );
  }
  await log
    .record({
      step: "rollback",
      outcome: detail.backToConvex === true ? "ok" : "failed",
      detail,
    })
    .catch(() => undefined);
};

const restartOnConvex = async (deps: MoveDeps, teakUserId: string) => {
  const cardIds = await deps.vault(teakUserId).unfinishedCards();
  let restarted = 0;
  for (let start = 0; start < cardIds.length; start += RESTART_BATCH) {
    const batch = cardIds.slice(start, start + RESTART_BATCH);
    restarted += (await deps.convex.restartCards(teakUserId, batch)).length;
  }
  return { candidates: cardIds.length, restarted };
};
