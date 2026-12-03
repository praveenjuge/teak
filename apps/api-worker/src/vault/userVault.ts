import { DurableObject } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import migrations from "../../migrations/vault/migrations.js";
import type { Env } from "../env";
import * as schema from "./schema";

/** The migrations the vault bundles; a woken vault has applied all of them. */
export const VAULT_MIGRATIONS = Object.keys(migrations.migrations).length;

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

  /** How many migrations this vault has applied. */
  appliedMigrations(): number {
    const { applied } = this.ctx.storage.sql
      .exec<{ applied: number }>(
        "SELECT count(*) AS applied FROM __drizzle_migrations"
      )
      .one();
    return applied;
  }
}

/** The vault of the user with this Teak ID. */
export const vaultFor = (env: Pick<Env, "USER_VAULT">, userId: string) =>
  env.USER_VAULT.getByName(userId);
