import { DurableObject } from "cloudflare:workers";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import migrations from "../../migrations/vault/migrations.js";
import type { NewAccount } from "../auth/bootstrap";
import type { PolarAccountEvent } from "../billing/polar";
import type { Row } from "../copy/codec";
import { type DigestResult, vaultStore, type WriteResult } from "../copy/store";
import { codecFor, copySpec } from "../copy/tables";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import type { ReadResponse } from "../reads/appApi";
import type { VaultDb } from "../reads/context";
import { type ReadCall, serveRead } from "../reads/serve";
import {
  continueAccountDeletion,
  vaultIsDeleting,
} from "../writes/account/deletion";
import { setUpNewAccount } from "../writes/account/signup";
import { queueBackendEvent } from "../writes/outbox";
import { runWrite, type WriteStores } from "../writes/run";
import { serveWrite, type WriteCall } from "../writes/serve";
import { nextTaskAt, runDueTasks } from "../writes/tasks";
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
   * which the Core Worker stores files for (phase 13).
   */
  async setUpNewAccount(account: NewAccount): Promise<void> {
    this.rememberOwner(account.teakUserId);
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
  }

  /** Runs the vault tasks that are due (src/writes/tasks.ts). */
  async alarm(): Promise<void> {
    const owner = this.ctx.storage.sql
      .exec<{ value: string }>(
        "SELECT value FROM vault_meta WHERE key = 'teak_user_id'"
      )
      .toArray()[0]?.value;
    if (!owner) {
      return;
    }
    await runDueTasks(this.writeStores(), this.env, owner);
    let deletionAt: number | null = null;
    if (vaultIsDeleting(this.writeStores())) {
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

  /** The vault's owner, which its alarm runs tasks as. */
  private rememberOwner(teakUserId: string): void {
    this.db
      .insert(schema.vaultMeta)
      .values({ key: "teak_user_id", value: teakUserId })
      .onConflictDoNothing()
      .run();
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
    const due = [nextTaskAt(stores), deleting].filter(
      (at): at is number => at !== null
    );
    if (!due.length) {
      return;
    }
    const next = Math.min(...due);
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
