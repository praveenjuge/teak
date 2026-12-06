import { DurableObject } from "cloudflare:workers";
import type { WorkflowRpcResponse } from "@teak/files-protocol";
import { eq } from "drizzle-orm";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import migrations from "../../migrations/vault/migrations.js";
import type { NewAccount } from "../auth/bootstrap";
import { nextAlarmJobAt, runAlarmJobs } from "../background/alarm";
import {
  backgroundContext,
  servesBackgroundWork,
  vaultServesAccount,
} from "../background/context";
import { serveGateway } from "../background/gateway";
import { GATEWAY_FUNCTIONS } from "../background/registry";
import { runVaultSweeps } from "../background/vaultSweeps";
import type { PolarAccountEvent } from "../billing/polar";
import type { Row } from "../copy/codec";
import { type DigestResult, vaultStore, type WriteResult } from "../copy/store";
import { codecFor, copySpec } from "../copy/tables";
import type { SeedResult } from "../devSeed/cards";
import {
  type DevSeedInput,
  isLocalDevWorker,
  runDevSeed,
} from "../devSeed/packs";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import type { InboundAnswer } from "../inbound/ingest";
import { type InboundCall, serveInboundInVault } from "../inbound/serve";
import type { ReadResponse } from "../reads/appApi";
import type { VaultDb } from "../reads/context";
import { type ReadCall, serveRead } from "../reads/serve";
import {
  activeJobs,
  clearEmbeddingLeases,
  markServesAccount,
  restartUnfinishedCards,
  unfinishedCardIds,
  unmarkServesAccount,
} from "../router/vaultMove";
import {
  continueAccountDeletion,
  vaultIsDeleting,
} from "../writes/account/deletion";
import { setUpNewAccount } from "../writes/account/signup";
import { queueBackendEvent } from "../writes/outbox";
import { spendLimit } from "../writes/rateLimits";
import { runWrite, type WriteStores } from "../writes/run";
import { serveWrite, type WriteCall } from "../writes/serve";
import { VaultDocs } from "../writes/store";
import { nextTaskAt, runDueTasks } from "../writes/tasks";
import {
  BACKUP_FORMAT,
  BACKUP_TASK,
  BACKUP_VERSION,
  type BackupHeader,
  BackupRefused,
  type BackupSummary,
  backupKey,
  backupPrefix,
  type EmbeddingReconcile,
  type RestoreSummary,
  readBackup,
  reconcileEmbeddings,
  restoreBackup,
  storeBackup,
  vectorLedger,
  writeBackup,
} from "./backup";
import * as schema from "./schema";

/** The migrations the vault bundles; a woken vault has applied all of them. */
export const VAULT_MIGRATIONS = Object.keys(migrations.migrations).length;

/** The vault's FTS5 indexes (migrations/vault/0002_card_search_fts.sql). */
export const SEARCH_INDEXES = ["card_search_fts", "card_text_fts"] as const;

const vaultCodec = (table: string) => {
  const spec = copySpec(table);
  if (spec?.home !== "vault") {
    throw new Error(`not a vault table: ${table}`);
  }
  return codecFor(spec);
};

/**
 * One user's vault: a SQLite Durable Object, named by the user's Teak ID
 * (`vaultFor`). Its tables migrate when it wakes, before it takes a call, so
 * a deploy never has to touch every user's storage.
 */
/** The mark a point-in-time recovery leaves until its restart applies it. */
const RECOVERY_PENDING_KEY = "recovery_pending";

export class UserVault extends DurableObject<Env> {
  private readonly db;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage, { schema });
    // A migration that throws resets the object, so the next call retries it.
    ctx.blockConcurrencyWhile(async () => {
      await migrate(this.db, migrations);
      this.db
        .insert(schema.vaultMeta)
        .values({ key: "created_at", value: String(Date.now()) })
        .onConflictDoNothing()
        .run();
    });
  }

  /**
   * Answers a read (src/reads): its port runs here, reading this vault's
   * SQLite in place and D1 for global tables.
   */
  serveRead(call: ReadCall): Promise<ReadResponse> {
    return serveRead(
      {
        vault: this.db as unknown as VaultDb,
        global: drizzleD1(this.env.GLOBAL_DB, { schema: globalSchema }),
      },
      this.env,
      call
    );
  }

  /**
   * Runs a write (src/writes): its port runs here in one transaction of this
   * vault's SQLite, reading D1 for global facts first.
   */
  async serveWrite(call: WriteCall): Promise<ReadResponse> {
    if (call.teakUserId) {
      this.rememberOwner(call.teakUserId);
    }
    const answer = await serveWrite(this.writeStores(), this.env, call);
    await this.armAlarm();
    return answer;
  }

  /**
   * Queues a backend analytics event for the vault's owner, in its outbox:
   * what a Polar webhook reports about the account (src/billing/polar.ts).
   */
  async recordAccountEvent(event: PolarAccountEvent): Promise<void> {
    this.rememberOwner(event.teakUserId);
    await runWrite(
      this.writeStores(),
      {
        env: this.env,
        global: this.writeStores().global,
        now: Date.now(),
        teakUserId: event.teakUserId,
      },
      (ctx) =>
        queueBackendEvent(
          ctx,
          event.event,
          event.teakUserId,
          {},
          {
            plan: event.plan,
          }
        )
    );
  }

  /**
   * Starts a new account's vault (`startVaultSetup`, `queueUserCreated`):
   * its setup row, its `user_signed_up` event and its onboarding cards,
   * which the Core Worker stores files for (src/background/onboarding.ts).
   */
  async setUpNewAccount(account: NewAccount): Promise<void> {
    this.rememberOwner(account.teakUserId);
    // Born here, with a `cloudflare` row from its first request
    // (src/auth/bootstrap.ts): the vault is its account's own from the
    // start, so its background work runs.
    markServesAccount(this.db as unknown as VaultDb, Date.now());
    await runWrite(
      this.writeStores(),
      {
        env: this.env,
        global: this.writeStores().global,
        now: Date.now(),
        teakUserId: account.teakUserId,
      },
      (ctx) => setUpNewAccount(ctx, account)
    );
    // Its onboarding cards and `user_signed_up` wait in the outbox, which
    // only the alarm sends: a new account may make no write for a while.
    await this.armAlarm();
  }

  /**
   * Save by email for the account whose vault this is (src/inbound): an
   * email from its sender, or an attachment of one the Core Worker stored.
   * Answers as Convex's inbound routes do.
   */
  async serveInbound(call: InboundCall): Promise<InboundAnswer> {
    this.rememberOwner(call.teakUserId);
    const answer = await serveInboundInVault(
      backgroundContext(this.writeStores(), this.env, call.teakUserId),
      call
    );
    await this.armAlarm();
    return answer;
  }

  /**
   * A Workflow's call through teak-api's gateway (src/background/gateway.ts),
   * for the run of an account whose vault this is. Refused where teak-api
   * takes no writes: no run is ever started for a vault there.
   */
  async serveGateway(
    teakUserId: string,
    payload: unknown
  ): Promise<WorkflowRpcResponse> {
    if (!this.servesWork()) {
      return {
        error: { code: "gateway_closed", message: "teak-api takes no writes" },
        ok: false,
      };
    }
    this.rememberOwner(teakUserId);
    const bg = backgroundContext(this.writeStores(), this.env, teakUserId);
    const answer = await serveGateway(
      GATEWAY_FUNCTIONS,
      { background: bg, write: bg.write },
      payload
    );
    await this.armAlarm();
    return answer;
  }

  /**
   * Seeds a dev pack into the vault's account (src/devSeed), on a local
   * teak-api only, then arms the alarm so the cards' processing runs start.
   */
  async runDevSeed(
    teakUserId: string,
    input: DevSeedInput
  ): Promise<SeedResult> {
    if (!isLocalDevWorker(this.env)) {
      throw new Error("Dev seeding runs only on a local teak-api");
    }
    this.rememberOwner(teakUserId);
    const result = await runDevSeed(
      backgroundContext(this.writeStores(), this.env, teakUserId),
      input
    );
    await this.armAlarm();
    return result;
  }

  /**
   * Charges one public API request to its caller's own limit
   * (`publicApiRequests`, src/auth/rateLimits.ts): a write of its own.
   */
  async chargeApiRequest(
    teakUserId: string,
    key: string
  ): Promise<{ ok: boolean; retryAt?: number }> {
    this.rememberOwner(teakUserId);
    return await runWrite(
      this.writeStores(),
      {
        env: this.env,
        global: this.writeStores().global,
        now: Date.now(),
        teakUserId,
      },
      (ctx) => {
        const result = spendLimit(ctx, "publicApiRequests", { key });
        return result.ok
          ? { ok: true }
          : { ok: false, retryAt: ctx.now + result.retryAfter };
      }
    );
  }

  /**
   * Runs the per-account tasks a cron's sweep names (src/background/
   * vaultSweeps.ts), then re-arms the alarm, which also restarts an outbox
   * whose alarm was lost.
   */
  async runSweeps(
    teakUserId: string,
    tasks: string[]
  ): Promise<{ failed: string[] }> {
    if (!this.servesWork()) {
      return { failed: [] };
    }
    this.rememberOwner(teakUserId);
    const result = await runVaultSweeps(
      backgroundContext(this.writeStores(), this.env, teakUserId),
      tasks.filter((task) => task !== BACKUP_TASK)
    );
    if (tasks.includes(BACKUP_TASK)) {
      try {
        const backup = await this.backUp(teakUserId);
        if (backup) {
          console.log("[backup] stored", {
            bytes: backup.bytes,
            tables: Object.keys(backup.rows).length,
          });
        }
      } catch (error) {
        console.error("[backup] failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        result.failed.push(BACKUP_TASK);
      }
    }
    await this.armAlarm();
    return result;
  }

  // Backups and point-in-time recovery (src/vault/backup.ts, and the
  // `/internal/accounts/<id>/backups` and `/restore` routes).

  /** The backup upload under way, which a deletion waits for. */
  private backupUpload: Promise<unknown> | null = null;

  /**
   * Writes the vault's backup to `VAULT_BACKUPS` and answers where it went:
   * null while the account is being deleted or, unless `always`, with no
   * card to keep. Throws without the bucket.
   */
  async backUp(
    teakUserId: string,
    options: { always?: boolean } = {}
  ): Promise<BackupSummary | null> {
    const bucket = this.env.VAULT_BACKUPS;
    if (!bucket) {
      throw new Error("No backup bucket is bound");
    }
    this.rememberOwner(teakUserId);
    if (this.deleting() || !(options.always || this.hasCards())) {
      return null;
    }
    const header: BackupHeader = {
      format: BACKUP_FORMAT,
      migrations: this.appliedMigrations(),
      takenAt: Date.now(),
      teakUserId: this.owner() ?? teakUserId,
      version: BACKUP_VERSION,
    };
    const { bytes, rows } = writeBackup(this.ctx.storage.sql, header);
    const key = backupKey(header.teakUserId, header.takenAt);
    // The deletion's last stage deletes the account's backups: it waits for
    // this upload (`alarm`), so none lands after it.
    const upload = storeBackup(bucket, key, bytes, header);
    this.backupUpload = upload.catch(() => undefined);
    try {
      await upload;
    } finally {
      this.backupUpload = null;
    }
    return { bytes: bytes.length, key, rows, takenAt: header.takenAt };
  }

  /**
   * Puts the vault back as one of its account's backups has it, and answers
   * what went back, with the bookmark that undoes it. A backup it won't use answers
   * `refused`; one it can't fetch throws.
   */
  async restoreFromBackup(
    teakUserId: string,
    key: string
  ): Promise<(RestoreSummary & { undo: string | null }) | { refused: string }> {
    const bucket = this.env.VAULT_BACKUPS;
    if (!bucket) {
      throw new Error("No backup bucket is bound");
    }
    if (!key.startsWith(backupPrefix(teakUserId))) {
      return { refused: "That backup isn't this account's" };
    }
    const refusal = this.restoreRefusal();
    if (refusal) {
      return { refused: refusal };
    }
    const object = await bucket.get(key);
    if (!object) {
      return { refused: "No such backup" };
    }
    const bytes = new Uint8Array(await object.arrayBuffer());
    let summary: RestoreSummary;
    let undo: string;
    try {
      const contents = readBackup(bytes);
      if (contents.header.teakUserId !== teakUserId) {
        return { refused: "That backup isn't this account's" };
      }
      if (contents.header.migrations > this.appliedMigrations()) {
        return {
          refused:
            "The backup is from a newer vault than this one: deploy that version first",
        };
      }
      // Nothing else runs in the vault from the undo bookmark to the end of
      // the restore, so the bookmark undoes exactly the restore.
      const restored = await this.ctx.blockConcurrencyWhile(
        async (): Promise<
          { refused: string } | { summary: RestoreSummary; undo: string }
        > => {
          const late = this.restoreRefusal();
          if (late) {
            return { refused: late };
          }
          // Without a bookmark there'd be no undo: this throws before any
          // row changes. Local runs answer a placeholder bookmark.
          const bookmark = await this.ctx.storage.getCurrentBookmark();
          return {
            summary: restoreBackup(
              this.ctx.storage.sql,
              (fn) => this.ctx.storage.transactionSync(fn),
              bytes,
              contents,
              this.appliedMigrations(),
              Date.now()
            ),
            undo: bookmark,
          };
        }
      );
      if ("refused" in restored) {
        return restored;
      }
      ({ summary, undo } = restored);
    } catch (error) {
      if (error instanceof BackupRefused) {
        return { refused: error.message };
      }
      throw error;
    }
    await this.armAlarm();
    return { ...summary, undo };
  }

  /** Why the vault can't be restored now, or null. */
  restoreRefusal(): string | null {
    return this.deleting()
      ? "The account is being deleted: restoring would bring its data back"
      : null;
  }

  /** A recovery bookmark: now, or for a time in the last 30 days. */
  async bookmark(at?: number): Promise<string> {
    return at === undefined
      ? await this.ctx.storage.getCurrentBookmark()
      : await this.ctx.storage.getBookmarkForTime(at);
  }

  /**
   * Sets the vault to come back as it was at `bookmark` when it next starts,
   * and answers the bookmark that undoes that; `restart` finishes it.
   */
  async restoreToBookmark(bookmark: string): Promise<{ undo: string }> {
    const undo = await this.ctx.storage.onNextSessionRestoreBookmark(bookmark);
    // Written after the bookmark, so the restore takes it away: if it is
    // still here after the restart, the restore didn't happen.
    this.db
      .insert(schema.vaultMeta)
      .values({ key: RECOVERY_PENDING_KEY, value: String(Date.now()) })
      .onConflictDoUpdate({
        set: { value: String(Date.now()) },
        target: schema.vaultMeta.key,
      })
      .run();
    return { undo };
  }

  /**
   * Restarts the vault, which applies a pending restore. The caller's call
   * fails as the vault's run ends; its next call reaches the restored vault.
   */
  restart(): void {
    this.ctx.abort("Restarting to restore the vault");
  }

  /** The vectors search by meaning holds now: a recovery's `before`. */
  vectorLedger() {
    return vectorLedger(this.ctx.storage.sql);
  }

  /**
   * Brings search by meaning up to a point-in-time recovery, given the
   * vectors it held `before` (`reconcileEmbeddings`).
   */
  async reconcileAfterRecovery(
    before: ReturnType<typeof vectorLedger>
  ): Promise<
    { applied: false } | { applied: true; embeddings: EmbeddingReconcile }
  > {
    const pending = eq(schema.vaultMeta.key, RECOVERY_PENDING_KEY);
    if (this.db.select().from(schema.vaultMeta).where(pending).get()) {
      this.db.delete(schema.vaultMeta).where(pending).run();
      return { applied: false };
    }
    let embeddings: EmbeddingReconcile = { reembed: 0, vectorsToDelete: 0 };
    this.ctx.storage.transactionSync(() => {
      embeddings = reconcileEmbeddings(
        this.ctx.storage.sql,
        before,
        Date.now()
      );
    });
    await this.armAlarm();
    return { applied: true, embeddings };
  }

  private deleting(): boolean {
    return vaultIsDeleting(this.writeStores());
  }

  private hasCards(): boolean {
    return (
      this.ctx.storage.sql
        .exec<{ found: number }>("SELECT EXISTS (SELECT 1 FROM cards) AS found")
        .one().found === 1
    );
  }

  /**
   * Runs the vault tasks that are due (src/writes/tasks.ts), then the
   * background jobs (src/background/alarm.ts): the outbox flush, and the
   * rest.
   */
  async alarm(): Promise<void> {
    const owner = this.owner();
    if (!owner) {
      return;
    }
    await runDueTasks(this.writeStores(), this.env, owner);
    if (this.servesWork()) {
      await runAlarmJobs(
        backgroundContext(this.writeStores(), this.env, owner)
      );
    }
    let deletionAt: number | null = null;
    if (this.deleting()) {
      await this.backupUpload;
      deletionAt = await continueAccountDeletion({
        env: this.env,
        global: this.writeStores().global,
        now: Date.now,
        stores: this.writeStores(),
        teakUserId: owner,
      });
    }
    await this.armAlarm(deletionAt);
  }

  private writeStores(): WriteStores {
    return {
      vault: this.db as unknown as VaultDb,
      global: drizzleD1(this.env.GLOBAL_DB, { schema: globalSchema }),
      transactionSync: (fn) => this.ctx.storage.transactionSync(fn),
    };
  }

  /** The vault's owner, once a call named it. */
  private owner(): string | undefined {
    return this.ctx.storage.sql
      .exec<{ value: string }>(
        "SELECT value FROM vault_meta WHERE key = 'teak_user_id'"
      )
      .toArray()[0]?.value;
  }

  /** The vault's owner, which its alarm runs tasks as. */
  private rememberOwner(teakUserId: string): void {
    this.db
      .insert(schema.vaultMeta)
      .values({ key: "teak_user_id", value: teakUserId })
      .onConflictDoNothing()
      .run();
  }

  /** Background work runs here: the vault is its account's (or all are). */
  private servesWork(): boolean {
    return servesBackgroundWork(this.env, this.db as unknown as VaultDb);
  }

  // A move (src/router/move.ts) hands the account to this vault through
  // these.

  /** Whether the vault is its account's source of truth. */
  servesAccount(): boolean {
    return vaultServesAccount(this.db as unknown as VaultDb);
  }

  /**
   * Makes the vault its account's source of truth, just before the routing
   * table says `cloudflare`: copies stop landing here, and the leases
   * Convex's embedding job held on copied rows are cleared. Answers how many
   * leases it cleared.
   */
  takeAccount(teakUserId: string): { leasesCleared: number } {
    this.rememberOwner(teakUserId);
    const vault = this.db as unknown as VaultDb;
    return this.ctx.storage.transactionSync(() => {
      markServesAccount(vault, Date.now());
      return { leasesCleared: clearEmbeddingLeases(vault) };
    });
  }

  /** Hands the account back: a move that failed before it committed. */
  releaseAccount(): void {
    unmarkServesAccount(this.db as unknown as VaultDb);
  }

  /** The copied exports, imports and link pastes still running on Convex. */
  activeJobs(): string[] {
    return activeJobs(this.db as unknown as VaultDb);
  }

  /** The copied cards whose processing was unfinished on Convex. */
  unfinishedCards(): string[] {
    return unfinishedCardIds(this.db as unknown as VaultDb);
  }

  /**
   * Once the account is on teak-api: starts over the cards whose processing
   * was underway on Convex, and arms the alarm for the vault's background
   * work. Answers the cards it restarted.
   */
  async finishMove(teakUserId: string): Promise<{ restarted: string[] }> {
    if (!this.servesAccount()) {
      throw new Error("This vault doesn't serve its account yet");
    }
    const restarted = await runWrite(
      this.writeStores(),
      {
        env: this.env,
        global: this.writeStores().global,
        now: Date.now(),
        teakUserId,
      },
      (ctx) => restartUnfinishedCards(ctx)
    );
    await this.armAlarm();
    return { restarted };
  }

  /** The copy tool never writes to a vault that serves its account. */
  private assertCopyable(): void {
    if (this.servesAccount()) {
      throw new Error(
        "This account is on teak-api: its vault is its own, so a copy from Convex would overwrite it"
      );
    }
  }

  /**
   * Sets the alarm for the next vault task, or for an account deletion
   * running here (now, or at `deletionAt` after a failure), if either waits.
   */
  private async armAlarm(deletionAt?: number | null): Promise<void> {
    const stores = this.writeStores();
    const deleting =
      deletionAt !== null && vaultIsDeleting(stores)
        ? (deletionAt ?? Date.now())
        : null;
    const jobs =
      this.owner() && this.servesWork()
        ? nextAlarmJobAt({
            docs: new VaultDocs(stores.vault),
            env: this.env,
            now: Date.now(),
            vault: stores.vault,
          })
        : null;
    const due = [nextTaskAt(stores), deleting, jobs].filter(
      (at): at is number => at !== null
    );
    if (!due.length) {
      return;
    }
    // At least a second out, so a job that can't progress never spins.
    const next = Math.max(Math.min(...due), Date.now() + 1000);
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > next) {
      await this.ctx.storage.setAlarm(next);
    }
  }

  /** How many migrations this vault has applied. */
  appliedMigrations(): number {
    const { applied } = this.ctx.storage.sql
      .exec<{ applied: number }>(
        "SELECT count(*) AS applied FROM __drizzle_migrations"
      )
      .one();
    return applied;
  }

  // The account copy (src/copy/copyAccount.ts) writes and checks a vault
  // through these, one Convex table at a time.

  /** Stores copied rows of a Convex table, one page in one transaction. */
  copyWrite(table: string, rows: Row[]): WriteResult {
    this.assertCopyable();
    const codec = vaultCodec(table);
    return this.ctx.storage.transactionSync(() =>
      vaultStore.write(this.ctx.storage.sql, codec, rows)
    );
  }

  /** The IDs of every row the vault holds for a Convex table. */
  copyIds(table: string): string[] {
    return vaultStore.ids(this.ctx.storage.sql, vaultCodec(table));
  }

  /** Deletes rows the source no longer has. */
  copyRemove(table: string, ids: string[]): number {
    this.assertCopyable();
    const codec = vaultCodec(table);
    return this.ctx.storage.transactionSync(() =>
      vaultStore.remove(this.ctx.storage.sql, codec, ids)
    );
  }

  /** Every document the vault holds for a Convex table. */
  copyDocuments(table: string) {
    return vaultStore.documents(this.ctx.storage.sql, vaultCodec(table));
  }

  /** The count and digest of a table's rows, read back as documents. */
  copyDigest(table: string): DigestResult {
    return vaultStore.digest(this.ctx.storage.sql, vaultCodec(table));
  }

  /**
   * Whether each FTS5 index matches its content table: null when they do,
   * else what SQLite found.
   */
  checkSearchIndexes(): string | null {
    for (const index of SEARCH_INDEXES) {
      try {
        // `rank` 1 also compares the index with the external content table.
        this.ctx.storage.sql.exec(
          `INSERT INTO ${index}(${index}, rank) VALUES ('integrity-check', 1)`
        );
      } catch (error) {
        return `${index}: ${(error as Error).message}`;
      }
    }
    return null;
  }
}

/** The vault of the user with this Teak ID. */
export const vaultFor = (env: Pick<Env, "USER_VAULT">, userId: string) =>
  env.USER_VAULT.getByName(userId);
