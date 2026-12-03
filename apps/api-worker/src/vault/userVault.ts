import { DurableObject } from "cloudflare:workers";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import migrations from "../../migrations/vault/migrations.js";
import type { Row } from "../copy/codec";
import { type DigestResult, vaultStore, type WriteResult } from "../copy/store";
import { codecFor, copySpec } from "../copy/tables";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import type { ReadResponse } from "../reads/appApi";
import type { VaultDb } from "../reads/context";
import { type ReadCall, serveRead } from "../reads/serve";
import { serveWrite, type WriteCall } from "../writes/serve";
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
  serveWrite(call: WriteCall): Promise<ReadResponse> {
    return serveWrite(
      {
        vault: this.db as unknown as VaultDb,
        global: drizzleD1(this.env.GLOBAL_DB, { schema: globalSchema }),
        transactionSync: (fn) => this.ctx.storage.transactionSync(fn),
      },
      this.env,
      call
    );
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
